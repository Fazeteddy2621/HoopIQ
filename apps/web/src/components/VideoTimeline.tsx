import { useRef, useState } from 'react';
import type { BreakSuggestion, SpriteInfo, VideoPeriod } from '../lib/videos.ts';
import { formatTime } from '../lib/videos.ts';

export type Lane = 'us' | 'opp' | 'tov' | 'other' | 'notes';
export const LANES: { key: Lane; label: string }[] = [
  { key: 'us', label: 'Our scoring' },
  { key: 'opp', label: 'Opponent' },
  { key: 'tov', label: 'Turnovers' },
  { key: 'other', label: 'Other plays' },
  { key: 'notes', label: 'Notes' },
];
const SHORT: Record<Lane, string> = { us: 'Us', opp: 'Opp', tov: 'TO', other: 'Other', notes: 'Notes' };

export interface Marker { id: string; ms: number; lane: Lane; label: string }

export const periodName = (p: number, regulation: number) =>
  p <= regulation ? (regulation === 2 ? `H${p}` : `Q${p}`) : `OT${p - regulation > 1 ? p - regulation : ''}`;

/**
 * Game timeline under the player. Each kind of marker has its own labelled lane (identity never
 * depends on colour alone); quarter bands sit on top, suggested breaks are hatched. Click or drag
 * anywhere to seek; hovering shows the thumbnail at that moment.
 */
export function VideoTimeline({ durationMs, currentMs, periods, regulation, breaks, markers, sprite, spriteUrl, onSeek }: {
  durationMs: number;
  currentMs: number;
  periods: VideoPeriod[];
  regulation: number;
  breaks: BreakSuggestion[];
  markers: Marker[];
  sprite: SpriteInfo | null;
  spriteUrl: string | null;
  onSeek: (ms: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ ms: number; x: number } | null>(null);
  const dragging = useRef(false);
  const pct = (ms: number) => `${(Math.max(0, Math.min(durationMs, ms)) / durationMs) * 100}%`;
  const msAt = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.round(Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * durationMs);
  };
  const near = hover ? markers.filter((m) => Math.abs(m.ms - hover.ms) <= durationMs * 0.006).slice(0, 4) : [];
  const thumb = hover && sprite && spriteUrl ? Math.min(sprite.count - 1, Math.floor(hover.ms / sprite.intervalMs)) : null;

  return (
    <div className="timeline-wrap">
      <div className="timeline-labels" aria-hidden="true">
        <span className="tl-label-periods">Quarters</span>
        {LANES.map((l) => <span key={l.key}>{SHORT[l.key]}</span>)}
      </div>
      <div
        ref={ref}
        className="timeline"
        role="slider"
        tabIndex={0}
        aria-label="Video timeline"
        aria-valuemin={0}
        aria-valuemax={Math.round(durationMs / 1000)}
        aria-valuenow={Math.round(currentMs / 1000)}
        aria-valuetext={`${formatTime(currentMs)} of ${formatTime(durationMs)}`}
        data-testid="timeline"
        onKeyDown={(e) => {
          const step = e.shiftKey ? 30_000 : 5_000;
          if (e.key === 'ArrowRight') { e.preventDefault(); onSeek(Math.min(durationMs, currentMs + step)); }
          if (e.key === 'ArrowLeft') { e.preventDefault(); onSeek(Math.max(0, currentMs - step)); }
          if (e.key === 'Home') { e.preventDefault(); onSeek(0); }
          if (e.key === 'End') { e.preventDefault(); onSeek(durationMs); }
        }}
        onPointerDown={(e) => { dragging.current = true; (e.target as Element).setPointerCapture?.(e.pointerId); onSeek(msAt(e.clientX)); }}
        onPointerMove={(e) => {
          const ms = msAt(e.clientX);
          setHover({ ms, x: e.clientX - ref.current!.getBoundingClientRect().left });
          if (dragging.current) onSeek(ms);
        }}
        onPointerUp={() => { dragging.current = false; }}
        onPointerCancel={() => { dragging.current = false; }}
        onPointerLeave={() => { if (!dragging.current) setHover(null); }}
      >
        <div className="tl-row tl-periods">
          {breaks.map((b, i) => (
            <div key={`b${i}`} className="tl-break" style={{ left: pct(b.startMs), width: `calc(${pct(b.endMs)} - ${pct(b.startMs)})` }} title="Possible break" />
          ))}
          {periods.map((p) => (
            <div key={p.period} className="tl-period" style={{ left: pct(p.startMs), width: `calc(${pct(p.endMs ?? durationMs)} - ${pct(p.startMs)})` }}>
              <span>{periodName(p.period, regulation)}</span>
            </div>
          ))}
        </div>
        {LANES.map((l) => (
          <div key={l.key} className={`tl-row tl-lane tl-${l.key}`}>
            {markers.filter((m) => m.lane === l.key).map((m) => <span key={m.id} className="tl-mark" style={{ left: pct(m.ms) }} />)}
          </div>
        ))}
        <div className="tl-playhead" style={{ left: pct(currentMs) }} />
        {hover && (
          <div className="tl-tip" style={{ left: Math.max(70, Math.min(hover.x, (ref.current?.clientWidth ?? 0) - 70)) }}>
            {thumb !== null && sprite && spriteUrl && (
              <div className="tl-thumb" style={{
                width: sprite.width, height: sprite.height, backgroundImage: `url(${spriteUrl})`,
                backgroundPosition: `-${(thumb % sprite.cols) * sprite.width}px -${Math.floor(thumb / sprite.cols) * sprite.height}px`,
              }} />
            )}
            <div className="num">{formatTime(hover.ms)}</div>
            {near.map((m) => <div key={m.id} className="tl-tip-row">{m.label}</div>)}
          </div>
        )}
      </div>
    </div>
  );
}
