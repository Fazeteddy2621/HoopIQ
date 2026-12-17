import { expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;

export async function signUpWithTeam(page: Page, shot?: string) {
  await page.goto('/');
  if (shot) await page.screenshot({ path: shot });
  await page.getByRole('button', { name: 'Create account' }).first().click();
  await page.getByLabel('Your name').fill('Coach Test');
  await page.getByLabel('Email').fill(`e2e${uniq()}@example.test`);
  await page.getByLabel('Password').fill('correct horse battery');
  await page.locator('button[type=submit]').click();
  await expect(page.getByRole('heading', { name: 'Set up your team' })).toBeVisible();
  await page.getByLabel('Team name').fill('Riverside Eagles');
  await page.getByRole('button', { name: 'Create team' }).click();
  await expect(page.getByRole('heading', { name: 'Riverside Eagles' })).toBeVisible();
}

/** Adds players through the API (shares the browser's session cookie). */
export async function seedPlayers(page: Page, n = 7) {
  const teams = await (await page.request.get('/api/teams')).json();
  const teamId = teams.teams[0].id as string;
  const names = ['Maya Lopez', 'Ava Kim', 'Zoe Ng', 'Leah Park', 'Nia Brooks', 'Iris Chen', 'Tess Ward', 'Ruby Diaz'];
  for (let i = 0; i < n; i++) {
    const [firstName, lastName] = names[i]!.split(' ');
    const r = await page.request.post(`/api/teams/${teamId}/players`, { data: { firstName, lastName, jerseyNumber: String(i + 1) } });
    expect(r.status()).toBe(201);
  }
  return teamId;
}

/** Creates a game through the setup screen with players #1–#5 starting, and opens the tracker. */
export async function createGame(page: Page, opponent = 'Hawks') {
  await page.goto('/games/new');
  await page.getByLabel('Opponent').fill(opponent);
  for (let i = 1; i <= 5; i++) await page.getByRole('button', { name: `Starter #${i}` }).click();
  await page.getByRole('button', { name: 'Create game & open tracker' }).click();
  await expect(page.getByTestId('clock')).toBeVisible();
  await expect(page.getByText('On court · 5')).toBeVisible();
  return page.url().split('/games/')[1]!.split('/')[0]!;
}

export const player = (page: Page, n: number) => page.locator('.panel.roster').getByRole('button', { name: new RegExp(`^#${n} `) });

export async function waitSynced(page: Page) {
  await expect(page.getByTestId('sync-status').first()).toContainText(/synced/i, { timeout: 20_000 });
}

/**
 * Wait until every pending write on this device has committed to IndexedDB.
 * A new read-write transaction over the same stores is queued behind the app's
 * transactions, so its completion means theirs are durable (safe to reload).
 */
export async function deviceWritesSettled(page: Page) {
  await page.waitForTimeout(50);
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const req = indexedDB.open('hoopiq');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const tx = req.result.transaction(['games', 'events', 'notes', 'outbox'], 'readwrite');
      tx.oncomplete = () => { req.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }));
}

type Ev = { type: string; player?: number; value?: number; turnoverType?: string; period?: number };
let seq = 0;
/**
 * Seeds a FINAL game through the real sync API (same path the tracker uses), with players #1–#5 starting.
 * `player` is the jersey number seeded by `seedPlayers`.
 */
export async function seedFinalGame(page: Page, teamId: string, opponent: string, day: string, events: Ev[]) {
  const team = (await (await page.request.get(`/api/teams/${teamId}`)).json()).team;
  const roster = (await (await page.request.get(`/api/teams/${teamId}/players`)).json()).players as { id: string; jerseyNumber: string }[];
  const pid = (n: number) => roster.find((p) => p.jerseyNumber === String(n))!.id;
  const id = crypto.randomUUID();
  const t0 = Date.parse(`${day}T18:00:00Z`);
  const at = () => new Date(t0 + ++seq * 1000).toISOString();
  const op = (o: object) => ({ opId: crypto.randomUUID(), createdAt: at(), ...o });
  const ev = (e: Ev) => ({
    id: crypto.randomUUID(), gameId: id, type: e.type, playerId: e.player ? pid(e.player) : null, period: e.period ?? 1, clockMs: 300000,
    recordedAt: at(), value: e.value ?? null, turnoverType: e.turnoverType ?? null, team: null, correctsEventId: null, source: 'live',
  });
  const settings = { periods: 4, periodMinutes: 8, overtimeMinutes: 4, foulLimit: 5 };
  const ops = [
    op({ kind: 'game.create', game: {
      id, teamId, seasonId: team.currentSeasonId, opponent, scheduledAt: `${day}T18:00:00.000Z`, location: 'Home gym', homeAway: 'home', info: null, settings,
      roster: roster.slice(0, 6).map((p) => ({ playerId: p.id, starter: Number(p.jerseyNumber) <= 5, jerseyNumber: p.jerseyNumber })),
    } }),
    ...[1, 2, 3, 4, 5].map((n) => op({ kind: 'event.record', confirmFinal: false, event: { ...ev({ type: 'SUB_IN', player: n }), clockMs: 480000 } })),
    ...events.map((e) => op({ kind: 'event.record', confirmFinal: false, event: ev(e) })),
    op({ kind: 'game.state', gameId: id, clock: { period: 4, clockMs: 0, running: false, anchorAt: 0 }, status: 'final' }),
  ];
  const r = await page.request.post('/api/sync', { data: { ops } });
  expect(r.status()).toBe(200);
  const results = (await r.json()).results as { status: string; message?: string }[];
  expect(results.filter((x) => x.status === 'rejected')).toEqual([]);
  return id;
}

/** Reads a file the page downloaded. */
export async function readDownload(page: Page, trigger: () => Promise<unknown>) {
  const [d] = await Promise.all([page.waitForEvent('download'), trigger()]);
  const fs = await import('node:fs/promises');
  return { name: d.suggestedFilename(), text: (await fs.readFile((await d.path())!)).toString('utf8') };
}

const E2E_DB = process.env.E2E_DATABASE_URL ?? 'postgres://hoopiq:hoopiq@localhost:5432/hoopiq_e2e';
/** Runs SQL against the e2e database (used only to seed what the app cannot create on its own). */
export const sql = (q: string) => execFileSync('psql', [E2E_DB, '-v', 'ON_ERROR_STOP=1', '-qtAc', q], { encoding: 'utf8' }).trim();

/** A 40 s 640x360 H.264/AAC test recording (generated once). */
export function clipFixture() {
  const dir = path.resolve('test-results/fixtures');
  const file = path.join(dir, 'clip-game.mp4');
  mkdirSync(dir, { recursive: true });
  if (!existsSync(file)) {
    execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=40',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=40', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file]);
  }
  return file;
}

/** Uploads through the real resumable-upload API, waits for processing, and marks Q1 from 0:00. */
export async function uploadVideo(page: Page, teamId: string, gameId: string | null, file: string, title = 'Test game video') {
  const buf = readFileSync(file);
  const r = await page.request.post(`/api/teams/${teamId}/videos`, { data: { filename: path.basename(file), size: buf.length, contentType: 'video/mp4', title, gameId, consent: true } });
  expect(r.status()).toBe(201);
  const { video, upload } = await r.json();
  for (let n = 1; n <= upload.partCount; n++) {
    const part = buf.subarray((n - 1) * upload.partSize, n * upload.partSize);
    const put = await page.request.put(`/api/videos/${video.id}/parts/${n}`, {
      data: part, headers: { 'content-type': 'application/octet-stream', 'x-part-sha256': createHash('sha256').update(part).digest('hex') },
    });
    expect(put.ok()).toBe(true);
  }
  expect((await page.request.post(`/api/videos/${video.id}/complete`)).ok()).toBe(true);
  await expect.poll(async () => (await (await page.request.get(`/api/videos/${video.id}`)).json()).video.status, { timeout: 90_000 }).toBe('ready');
  expect((await page.request.put(`/api/videos/${video.id}/periods`, { data: { periods: [{ period: 1, startMs: 0, endMs: null }] } })).ok()).toBe(true);
  return video.id as string;
}
