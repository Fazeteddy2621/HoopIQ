import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { signUpWithTeam, seedPlayers, seedFinalGame } from './helpers.ts';

/**
 * HoopIQ AI review, highlights and assistant, end to end. The e2e server runs WITHOUT an AI key, so:
 *  - the unavailable state is checked for real (no fake answers anywhere), and
 *  - AI suggestions are inserted straight into the e2e database, exactly as the analysis worker stores
 *    them, to exercise the human review flow: confirm (with a corrected player), link to a play already
 *    tracked live (no double count), reject, then highlights and a real MP4 reel export.
 */
const DB = process.env.E2E_DATABASE_URL ?? 'postgres://hoopiq:hoopiq@localhost:5432/hoopiq_e2e';
const DIR = path.resolve('test-results/fixtures');
const CLIP = path.join(DIR, 'ai-game.mp4');

function fixture() {
  mkdirSync(DIR, { recursive: true });
  if (!existsSync(CLIP)) {
    execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=40',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=40', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', CLIP]);
  }
}
const sql = (q: string) => execFileSync('psql', [DB, '-v', 'ON_ERROR_STOP=1', '-qtAc', q], { encoding: 'utf8' }).trim();

/** Uploads through the real resumable-upload API and waits for processing. */
async function uploadVideo(page: Page, teamId: string, gameId: string) {
  const buf = readFileSync(CLIP);
  const r = await page.request.post(`/api/teams/${teamId}/videos`, { data: { filename: 'ai-game.mp4', size: buf.length, contentType: 'video/mp4', title: 'AI review game', gameId, consent: true } });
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
  // Period 1 starts at 0:00 so suggestions can be placed on the game clock.
  expect((await page.request.put(`/api/videos/${video.id}/periods`, { data: { periods: [{ period: 1, startMs: 0, endMs: null }] } })).ok()).toBe(true);
  return video.id as string;
}

function seedSuggestions(teamId: string, videoId: string, p1: string) {
  const run = sql(`insert into ai_runs (video_id, team_id, status, provider, model, start_ms, end_ms, done_ms, our_jersey, opp_jersey, frames_analyzed, windows_total, windows_done, usage, finished_at)
    values ('${videoId}', '${teamId}', 'complete', 'anthropic', 'e2e-seeded', 0, 40000, 40000, 'white', 'navy', 40, 5, 5,
    '{"inputTokens":24000,"outputTokens":6000,"cacheReadTokens":0,"requests":5,"costUsd":0.22}', now()) returning id`).split('\n')[0];
  const ev = (type: string, ms: number, conf: number, extra: string) => sql(`insert into ai_events (run_id, video_id, team_id, type, team, video_ms, confidence, identity, description, status, jersey_number, jersey_confidence, suggested_player_id, identity_reason)
    values ('${run}', '${videoId}', '${teamId}', '${type}', 'us', ${ms}, ${conf}, ${extra})`);
  ev('FG3_MADE', 10000, 0.92, `'identified', 'Catch-and-shoot three from the left wing', 'suggested', '1', 0.95, '${p1}', null`);
  ev('STL', 20000, 0.81, `'unidentified', 'Steal at half court, jumps the passing lane', 'suggested', null, null, null, 'Jersey number not legible'`);
  ev('FG2_MADE', 30000, 0.55, `'unidentified', 'Layup in transition', 'suggested', null, null, null, 'Jersey number not legible'`);
}

test('AI suggestions are reviewed by a person before they count; highlights and the assistant', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop' && info.project.name !== 'ipad-landscape', 'AI review runs on desktop and iPad');
  test.setTimeout(240_000);
  fixture();
  await signUpWithTeam(page);
  const teamId = await seedPlayers(page);
  // A final game where #1's three was already tracked live at 5:00 of the first quarter.
  const gameId = await seedFinalGame(page, teamId, 'Hawks', '2026-11-20', [{ type: 'FG3_MADE', player: 1 }]);
  const roster = (await (await page.request.get(`/api/teams/${teamId}/players`)).json()).players as { id: string; jerseyNumber: string }[];
  const pid = (n: number) => roster.find((p) => p.jerseyNumber === String(n))!.id;
  const videoId = await uploadVideo(page, teamId, gameId);
  seedSuggestions(teamId, videoId, pid(1));
  const season = async () => (await (await page.request.get(`/api/teams/${teamId}/stats`)).json()).season;
  const boxBefore = await season();

  // HoopIQ dashboard tells the truth about AI.
  await page.goto('/hoopiq');
  await expect(page.getByTestId('ai-status')).toContainText('AI analysis is unavailable on this server');

  await page.goto(`/hoopiq/videos/${videoId}?tab=ai`);
  const panel = page.getByTestId('ai-panel');
  await expect(panel.getByTestId('ai-unavailable')).toBeVisible();
  await expect(panel.getByTestId('ai-run')).toContainText('Analysis complete');
  await expect(panel.getByRole('button', { name: 'Start analysis' })).toHaveCount(0);
  const rows = panel.getByTestId('ai-event');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(1)).toContainText('Player not identified');
  await page.screenshot({ path: `test-results/shots/${info.project.name}-ai-review.png` });

  // 1) The three was already tracked live: confirming warns about a duplicate and links instead of double counting.
  await rows.filter({ hasText: '3-pt make' }).getByRole('button', { name: 'Review & confirm' }).click();
  const modal = page.getByRole('dialog', { name: 'Confirm AI suggestion' });
  await expect(modal.getByLabel('Player')).toHaveValue(pid(1));
  await expect(modal.getByLabel('Game clock (m:ss)')).toHaveValue('7:50'); // estimated from the marked quarter
  await modal.getByLabel('Game clock (m:ss)').fill('5:02');
  const confirmBtn = modal.getByRole('button', { name: 'Confirm into box score' });
  await expect(confirmBtn).toBeDisabled(); // final game: explicit confirmation required
  await modal.getByLabel(/I confirm changing its official statistics/).check();
  await confirmBtn.click();
  await expect(modal.getByTestId('duplicate-warning')).toContainText('may already be in the box score');
  await modal.getByRole('button', { name: 'Same play — link' }).click();
  await expect(modal).toHaveCount(0);

  // 2) The steal: the AI could not read the number — the coach picks the player.
  await rows.filter({ hasText: 'Steal' }).getByRole('button', { name: 'Review & confirm' }).click();
  await expect(modal.getByText(/could not identify the player/)).toBeVisible();
  await modal.getByLabel('Player').selectOption(pid(2));
  await modal.getByLabel(/I confirm changing its official statistics/).check();
  await modal.getByRole('button', { name: 'Confirm into box score' }).click();
  await expect(modal).toHaveCount(0);

  // 3) The low-confidence layup is wrong: reject it.
  await rows.filter({ hasText: '2-pt make' }).getByRole('button', { name: 'Reject' }).click();
  await expect(panel.getByText('Nothing left to review.')).toBeVisible();
  await panel.getByRole('button', { name: /^Confirmed/ }).click();
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: '3-pt make' })).toContainText('Matched a tracked play');
  await expect(rows.filter({ hasText: 'Steal' })).toContainText('Corrected');

  // Official stats: the three counted once, the steal once, the rejected layup never.
  const box = await season();
  type Line = { playerId: string; totals: { fg3m: number; stl: number; fg2m: number } };
  const line = (b: { players: Line[] }, n: number) => b.players.find((x) => x.playerId === pid(n))?.totals;
  expect(line(box, 1)!.fg3m).toBe(line(boxBefore, 1)!.fg3m);
  expect(line(box, 2)!.stl).toBe((line(boxBefore, 2)?.stl ?? 0) + 1);
  expect(box.team.totals.fg2m).toBe(boxBefore.team.totals.fg2m);

  // Highlights: the confirmed steal and the linked three are verified clips; build and export a reel.
  await page.goto('/hoopiq/highlights');
  const clips = page.getByTestId('clips');
  await expect(clips.getByRole('link')).toHaveCount(2);
  await expect(clips).toContainText('Steal — Ava Kim (#2)');
  await expect(clips.getByText('Unconfirmed')).toHaveCount(0);
  await page.getByLabel('Type').selectOption('defense');
  await page.getByLabel('Player').selectOption(pid(2));
  await page.getByRole('button', { name: 'Create reel' }).click();
  await expect(page.getByRole('heading', { name: 'Defense — Ava Kim' })).toBeVisible();
  const items = page.getByTestId('reel-items');
  await expect(items.locator('li')).toHaveCount(1);
  // Trim the clip to 4 s, rename, save, then export.
  await page.getByLabel('Clip 1 end, seconds').fill(String(18));
  await page.getByLabel('Clip 1 start, seconds').fill(String(14));
  await page.getByLabel('Title').fill('Ava — defense');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('heading', { name: 'Ava — defense' })).toBeVisible();
  await page.getByRole('button', { name: 'Export MP4' }).click();
  const download = page.getByRole('link', { name: 'Download MP4' });
  await expect(download).toBeVisible({ timeout: 60_000 });
  const reelId = page.url().split('/').pop()!;
  const file = await page.request.get(`/api/reels/${reelId}/download`);
  expect(file.headers()['content-type']).toBe('video/mp4');
  const mp4 = path.join(DIR, `reel-${info.project.name}.mp4`);
  execFileSync('bash', ['-c', `cat > ${mp4}`], { input: await file.body() });
  const dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', mp4], { encoding: 'utf8' }));
  expect(dur).toBeGreaterThan(3.5);
  expect(dur).toBeLessThan(4.6);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-reel.png` });

  // Player page: the film breakdown links the steal to the video, and AI reports say they are unavailable.
  await page.goto(`/players/${pid(2)}`);
  const film = page.getByTestId('film-breakdown');
  await expect(film).toContainText('1 STL');
  await film.getByRole('link', { name: 'Watch' }).first().click();
  await expect(page).toHaveURL(new RegExp(`/hoopiq/videos/${videoId}\\?t=`));
  await expect.poll(() => page.getByTestId('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(5);

  // Assistant: unavailable without a key — nothing is made up, input disabled.
  await page.goto('/hoopiq/assistant');
  await expect(page.getByTestId('ai-unavailable')).toBeVisible();
  await expect(page.getByLabel('Message')).toBeDisabled();
  await page.getByRole('tab', { name: 'Reports' }).click();
  await expect(page.getByRole('button', { name: 'Generate AI report' })).toBeDisabled();
  const chat = await page.request.post(`/api/teams/${teamId}/ai/conversations`, { data: { message: 'Who leads in steals?' } });
  expect(chat.status()).toBe(503);
});
