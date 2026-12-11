import { spawn } from 'node:child_process';
import type { BreakSuggestion } from '../db/schema.ts';

export class ToolError extends Error {
  constructor(message: string, public stderr: string) { super(message); }
}

interface RunOpts {
  /** Called with 0..1 as ffmpeg reports `out_time` (needs `-progress pipe:1` in args and a known duration). */
  onProgress?: (fraction: number) => void;
  durationMs?: number;
  signal?: AbortSignal;
}

/** Run ffmpeg/ffprobe without a shell (arguments are never interpolated into a command line). */
export function run(bin: string, args: string[], opts: RunOpts = {}): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], signal: opts.signal });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (opts.onProgress && opts.durationMs) {
        for (const m of chunk.matchAll(/out_time_us=(\d+)/g)) {
          opts.onProgress(Math.min(1, Number(m[1]) / 1000 / opts.durationMs));
        }
      } else stdout += chunk;
    });
    // Keep the tail only: a 2-hour analysis pass can print a lot.
    child.stderr.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-2_000_000); });
    child.on('error', (e) => reject(new ToolError(`Could not run ${bin}: ${e.message}`, stderr)));
    child.on('close', (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new ToolError(`${bin} exited with code ${code}`, stderr));
    });
  });
}

export interface ProbeResult {
  durationMs: number;
  width: number;
  height: number;
  videoCodec: string;
  pixFmt: string | null;
  audioCodec: string | null;
  fps: number | null;
  formatName: string;
  recordedAt: string | null;
}

interface FfStream {
  codec_type?: string; codec_name?: string; width?: number; height?: number; pix_fmt?: string;
  avg_frame_rate?: string; r_frame_rate?: string; duration?: string;
  tags?: Record<string, string>; side_data_list?: { rotation?: number }[];
}

export function parseProbe(json: string): ProbeResult {
  const data = JSON.parse(json) as { streams?: FfStream[]; format?: { duration?: string; format_name?: string; tags?: Record<string, string> } };
  const v = data.streams?.find((s) => s.codec_type === 'video' && s.codec_name !== 'mjpeg' && s.codec_name !== 'png');
  if (!v || !v.width || !v.height) throw new Error('The file has no video track that can be read');
  const a = data.streams?.find((s) => s.codec_type === 'audio');
  const duration = Number(data.format?.duration ?? v.duration);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('Could not read the video duration');
  // Phones store portrait video as landscape frames plus a rotation; report what viewers see.
  const rotation = Math.abs(v.side_data_list?.find((d) => typeof d.rotation === 'number')?.rotation ?? Number(v.tags?.rotate ?? 0));
  const turned = rotation % 180 === 90;
  const rate = (v.avg_frame_rate && v.avg_frame_rate !== '0/0' ? v.avg_frame_rate : v.r_frame_rate) ?? '';
  const [n, d] = rate.split('/').map(Number);
  const fps = n && d ? Math.round((n / d) * 100) / 100 : null;
  const tags = { ...data.format?.tags, ...v.tags };
  const created = tags['com.apple.quicktime.creationdate'] ?? tags.creation_time;
  const createdDate = created ? new Date(created) : null;
  // Cameras with an unset clock write 1970/1904 epochs: treat those as unknown rather than inventing a time.
  const recordedAt = createdDate && !Number.isNaN(createdDate.getTime()) && createdDate.getUTCFullYear() > 2000 ? createdDate.toISOString() : null;
  return {
    durationMs: Math.round(duration * 1000),
    width: turned ? v.height : v.width,
    height: turned ? v.width : v.height,
    videoCodec: v.codec_name ?? 'unknown',
    pixFmt: v.pix_fmt ?? null,
    audioCodec: a?.codec_name ?? null,
    fps,
    formatName: data.format?.format_name ?? '',
    recordedAt,
  };
}

/** True when common browsers (Chrome, Safari, Edge, Firefox) can play the original directly. */
export function browserPlayable(p: ProbeResult) {
  const container = /mp4|mov/.test(p.formatName);
  const video = p.videoCodec === 'h264' && (p.pixFmt === null || /^yuvj?420p$/.test(p.pixFmt));
  const audio = p.audioCodec === null || p.audioCodec === 'aac' || p.audioCodec === 'mp3';
  return container && video && audio;
}

interface Interval { start: number; end: number }

/** Pull blackdetect / freezedetect / silencedetect intervals (seconds) out of ffmpeg's log. */
export function parseDetections(stderr: string, durationSec: number) {
  const black: Interval[] = [];
  for (const m of stderr.matchAll(/black_start:\s*([\d.]+)\s+black_end:\s*([\d.]+)/g)) {
    black.push({ start: Number(m[1]), end: Number(m[2]) });
  }
  const pairs = (startRe: RegExp, endRe: RegExp) => {
    const out: Interval[] = [];
    const events: { t: number; kind: 's' | 'e'; at: number }[] = [];
    for (const m of stderr.matchAll(startRe)) events.push({ t: Number(m[1]), kind: 's', at: m.index });
    for (const m of stderr.matchAll(endRe)) events.push({ t: Number(m[1]), kind: 'e', at: m.index });
    events.sort((a, b) => a.at - b.at);
    let open: number | null = null;
    for (const e of events) {
      if (e.kind === 's') open = e.t;
      else if (open !== null) { out.push({ start: open, end: e.t }); open = null; }
    }
    // A pause that runs to the end of the file never gets an end line.
    if (open !== null) out.push({ start: open, end: durationSec });
    return out;
  };
  const frozen = pairs(/freeze_start:\s*([\d.]+)/g, /freeze_end:\s*([\d.]+)/g);
  const silent = pairs(/silence_start:\s*(-?[\d.]+)/g, /silence_end:\s*([\d.]+)/g)
    .map((i) => ({ start: Math.max(0, i.start), end: i.end }));
  return { black, frozen, silent };
}

/**
 * Combine detections into possible breaks. A stretch counts when black or frozen picture lasts
 * at least `minSec`; silence alone is too common in gyms to suggest a break, so it only adds
 * weight to a picture signal that overlaps it.
 */
const MAX_BREAK_SEC = 25 * 60;

export function suggestBreaks(d: ReturnType<typeof parseDetections>, minSec: number): BreakSuggestion[] {
  const picture = [
    ...d.black.map((i) => ({ ...i, signal: 'black' as const })),
    ...d.frozen.map((i) => ({ ...i, signal: 'frozen' as const })),
  ].sort((a, b) => a.start - b.start);
  const merged: { start: number; end: number; signals: Set<BreakSuggestion['signals'][number]> }[] = [];
  for (const i of picture) {
    const last = merged[merged.length - 1];
    if (last && i.start <= last.end + 2) {
      last.end = Math.max(last.end, i.end);
      last.signals.add(i.signal);
    } else merged.push({ start: i.start, end: i.end, signals: new Set([i.signal]) });
  }
  return merged
    // Longer than any real stoppage (halftime included): a static camera view, not a break.
    .filter((m) => m.end - m.start >= minSec && m.end - m.start <= MAX_BREAK_SEC)
    .map((m) => {
      const overlapSilent = d.silent.some((s) => s.start < m.end && s.end > m.start);
      if (overlapSilent) m.signals.add('silent');
      return { startMs: Math.round(m.start * 1000), endMs: Math.round(m.end * 1000), signals: [...m.signals].sort() };
    });
}
