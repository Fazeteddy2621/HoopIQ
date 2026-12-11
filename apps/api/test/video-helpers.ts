import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { App, makeClient } from './helpers.ts';

type Client = Awaited<ReturnType<typeof makeClient>>;
export const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
export const ffmpeg = (args: string[]) => execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...args]);

/** Upload a whole file in parts and complete it. Returns the video id and file bytes. */
export async function uploadFile(app: App, c: Client, teamId: string, file: string, partSize: number) {
  const buf = readFileSync(file);
  const name = file.split('/').pop()!;
  const r = await c.call('POST', `/teams/${teamId}/videos`, { filename: name, size: buf.length, lastModified: Date.now(), consent: true });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  const id = r.body.video.id as string;
  for (let n = 1; n <= r.body.upload.partCount; n++) {
    const part = buf.subarray((n - 1) * partSize, n * partSize);
    const res = await app.inject({
      method: 'PUT', url: `/api/videos/${id}/parts/${n}`, payload: part,
      headers: { 'content-type': 'application/octet-stream', 'x-part-sha256': sha(part) }, cookies: { hoopiq_session: c.cookie },
    });
    if (res.statusCode !== 200) throw new Error(res.body);
  }
  const done = await c.call('POST', `/videos/${id}/complete`);
  if (done.status !== 202) throw new Error(JSON.stringify(done.body));
  return { id, buf };
}

export async function waitForStatus(c: Client, id: string, status: 'ready' | 'failed', ms = 120_000) {
  const until = Date.now() + ms;
  for (;;) {
    const r = await c.call('GET', `/videos/${id}`);
    if (r.body.video.status === status) return r.body;
    if (r.body.video.status === 'failed') throw new Error(`failed: ${r.body.video.error}`);
    if (Date.now() > until) throw new Error(`timed out in ${r.body.video.status}: ${JSON.stringify(r.body.job)}`);
    await new Promise((res) => setTimeout(res, 250));
  }
}
