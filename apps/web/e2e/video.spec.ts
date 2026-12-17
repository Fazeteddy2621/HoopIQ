import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { signUpWithTeam, seedPlayers } from './helpers.ts';

/**
 * HoopIQ video infrastructure, end to end: upload in parts, server processing, the Processing
 * Center, playback, quarters (manual + confirmed break suggestion), game sync, timestamp notes,
 * resume after an interrupted upload, offline pause, and deletion.
 */
const DIR = path.resolve('test-results/fixtures');
const GAME = path.join(DIR, 'game.mp4');
const OTHER = path.join(DIR, 'other.mp4');
const RECORDED = '2026-11-20T19:00:00Z';

function fixtures() {
  mkdirSync(DIR, { recursive: true });
  const enc = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '10', '-c:a', 'aac'];
  if (!existsSync(GAME)) {
    // 15 s of play, 25 s black + silent (a stoppage), 20 s of play: ~60 s, a few MB (several 1 MiB parts).
    execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=15', '-f', 'lavfi', '-i', 'color=black:size=640x360:rate=25:duration=25',
      '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=20',
      '-f', 'lavfi', '-i', 'sine=frequency=330:duration=15', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=25', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=20',
      '-filter_complex', '[0:v][3:a][1:v][4:a][2:v][5:a]concat=n=3:v=1:a=1[v][a]', '-map', '[v]', '-map', '[a]',
      ...enc, '-b:v', '600k', '-metadata', `creation_time=${RECORDED}`, GAME]);
  }
  if (!existsSync(OTHER)) {
    // Same size is irrelevant: a different recording must never be accepted as the resumed file.
    execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=15:duration=5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', OTHER]);
  }
}

/** A final game whose plays were tracked while the recording ran (5 s, 12 s and 45 s in). */
async function seedTrackedGame(page: Page, teamId: string) {
  const team = (await (await page.request.get(`/api/teams/${teamId}`)).json()).team;
  const roster = (await (await page.request.get(`/api/teams/${teamId}/players`)).json()).players as { id: string; jerseyNumber: string }[];
  const id = crypto.randomUUID();
  const t0 = Date.parse(RECORDED);
  const op = (o: object) => ({ opId: crypto.randomUUID(), createdAt: new Date().toISOString(), ...o });
  const ev = (type: string, atSec: number, extra: object = {}) => op({ kind: 'event.record', confirmFinal: false, event: {
    id: crypto.randomUUID(), gameId: id, type, playerId: null, period: 1, clockMs: 400000, recordedAt: new Date(t0 + atSec * 1000).toISOString(),
    value: null, turnoverType: null, team: null, correctsEventId: null, source: 'live', ...extra,
  } });
  const ops = [
    op({ kind: 'game.create', game: {
      id, teamId, seasonId: team.currentSeasonId, opponent: 'Hawks', scheduledAt: '2026-11-20T19:00:00.000Z', location: null, homeAway: 'home', info: null,
      settings: { periods: 4, periodMinutes: 8, overtimeMinutes: 4, foulLimit: 5 },
      roster: roster.slice(0, 5).map((p) => ({ playerId: p.id, starter: true, jerseyNumber: p.jerseyNumber })),
    } }),
    ev('FG3_MADE', 5, { playerId: roster[0]!.id }),
    ev('TOV', 12, { playerId: roster[1]!.id, turnoverType: 'bad_pass' }),
    ev('OPP_SCORE', 45, { value: 2, team: 'opp' }),
    op({ kind: 'game.state', gameId: id, clock: { period: 4, clockMs: 0, running: false, anchorAt: 0 }, status: 'final' }),
  ];
  const r = await page.request.post('/api/sync', { data: { ops } });
  expect((await r.json()).results.every((x: { status: string }) => x.status === 'applied')).toBe(true);
}

async function openHoopIQ(page: Page, compact: boolean) {
  if (compact) {
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'More' }).click();
    await page.getByRole('navigation', { name: 'More sections' }).getByRole('link', { name: 'HoopIQ Video' }).click();
  } else {
    await page.getByRole('link', { name: 'HoopIQ Video' }).click();
  }
  await expect(page.getByRole('heading', { name: 'HoopIQ', exact: true })).toBeVisible();
}

async function uploadFromForm(page: Page, file: string, title: string) {
  await page.getByRole('link', { name: 'Upload video' }).first().click();
  await page.getByLabel('Recording', { exact: true }).setInputFiles(file);
  await expect(page.getByTestId('file-summary')).toContainText(path.basename(file));
  await page.getByLabel('Title').fill(title);
  const start = page.getByRole('button', { name: 'Start upload' });
  await expect(start).toBeDisabled(); // consent required
  await page.getByLabel(/I have permission to record and upload/).check();
  await start.click();
  await expect(page.getByRole('heading', { name: 'Processing Center' })).toBeVisible();
}

const card = (page: Page, title: string) => page.getByTestId('processing-card').filter({ has: page.getByRole('heading', { name: title }) });

test.beforeAll(fixtures);

test('upload, process, watch, label quarters, sync plays, timestamp notes, delete', async ({ page }, info) => {
  test.skip(info.project.name === 'ipad-portrait', 'Covered by the other device projects');
  test.setTimeout(150_000);
  const compact = info.project.name === 'iphone';
  await signUpWithTeam(page);
  const teamId = await seedPlayers(page, 5);
  await seedTrackedGame(page, teamId);
  await page.reload();

  await openHoopIQ(page, compact);
  await expect(page.getByTestId('highlights-card')).toBeVisible(); // AI features are on hold: no AI status shown
  await expect(page.getByTestId('ai-coming-soon')).toContainText('Coming in a future update');
  await uploadFromForm(page, GAME, 'Hawks full game');

  const c = card(page, 'Hawks full game');
  await expect(c).toBeVisible();
  await expect(c.getByText('Ready to watch')).toBeVisible({ timeout: 60_000 });
  // AI is on hold: no AI stages at all.
  await expect(c.locator('.step-na')).toHaveCount(0);
  await expect(c.getByText('Ready: playback, thumbnails, the timeline, quarter labelling and clips.')).toBeVisible();
  await page.screenshot({ path: `test-results/shots/${info.project.name}-processing.png` });

  await c.getByRole('link', { name: 'Watch' }).click();
  await expect(page.getByRole('heading', { name: 'Hawks full game' })).toBeVisible();
  const video = page.getByTestId('video');
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  expect(await video.evaluate((v: HTMLVideoElement) => Math.round(v.duration))).toBe(60);
  await expect(page.getByTestId('current-time')).toContainText('0:00 / 1:00');

  // Play for real, then pause.
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 10_000 }).toBeGreaterThan(0.3);
  await page.getByRole('button', { name: 'Pause', exact: true }).click();

  // Link the tracked game: plays land where they happened (the camera's start time is in the file).
  await page.getByRole('tab', { name: 'Game' }).click();
  await page.getByLabel('Tracked game').selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(/from the camera/)).toBeVisible();
  await page.getByRole('tab', { name: 'Plays' }).click();
  const plays = page.getByTestId('timeline-events');
  await expect(plays.locator('li')).toHaveCount(3);
  await expect(plays.locator('li').nth(0)).toContainText('0:05');
  await expect(plays.locator('li').nth(0)).toContainText('3PT made');
  await expect(plays.locator('li').nth(2)).toContainText('0:45');
  await expect(page.locator('.tl-us .tl-mark')).toHaveCount(1);
  await expect(page.locator('.tl-opp .tl-mark')).toHaveCount(1);
  await expect(page.locator('.tl-tov .tl-mark')).toHaveCount(1);
  // Clicking a play jumps the video there.
  await plays.getByRole('button', { name: 'Jump to 0:12' }).click();
  await expect(page.getByTestId('current-time')).toContainText('0:12');
  expect(Math.round(await video.evaluate((v: HTMLVideoElement) => v.currentTime))).toBe(12);

  // Sync to a play: "the 3-pointer happens here (0:12)" moves every play 7 s later; camera time restores it.
  await page.getByRole('tab', { name: 'Game' }).click();
  await page.getByLabel('1. Choose a play you can find in the video').selectOption({ index: 1 });
  await page.getByRole('button', { name: 'It happens at 0:12' }).click();
  await expect(page.getByText('Plays synced to the video')).toBeVisible();
  await expect(page.getByText(/\(set by you\)/)).toBeVisible();
  await page.getByRole('tab', { name: 'Plays' }).click();
  await expect(plays.locator('li').nth(0)).toContainText('0:12');
  await page.getByRole('tab', { name: 'Game' }).click();
  await page.getByRole('button', { name: 'Use camera time' }).click();
  await expect(page.getByText(/from the camera/)).toBeVisible();
  await page.getByRole('tab', { name: 'Plays' }).click();
  await expect(plays.locator('li').nth(0)).toContainText('0:05');

  // Quarters: mark Q1 at the start, confirm the suggested break, and the next quarter follows it.
  await page.getByTestId('timeline').focus();
  await page.keyboard.press('Home');
  await page.getByRole('tab', { name: 'Quarters' }).click();
  const breaks = page.getByTestId('break-list').locator('li');
  await expect(breaks).toHaveCount(1);
  await expect(breaks.first()).toContainText('black picture');
  await expect(breaks.first().getByRole('button', { name: 'Mark the quarter before it first' })).toBeDisabled();
  await page.getByRole('button', { name: 'Start Q1 at 0:00' }).click();
  await breaks.first().getByRole('button', { name: 'Use as break after Q1' }).click();
  await page.getByRole('button', { name: 'Save quarters' }).click();
  await expect(page.getByText('Quarters saved')).toBeVisible();
  const periods = page.getByTestId('period-list').locator('li');
  await expect(periods).toHaveCount(2);
  await expect(periods.nth(0)).toContainText('0:15'); // Q1 ends when the picture went black
  await expect(periods.nth(1)).toContainText('0:40'); // Q2 starts when play resumed
  await page.getByRole('navigation', { name: 'Jump to quarter' }).getByRole('button', { name: /Q2/ }).click();
  await expect(page.getByTestId('current-time')).toContainText('0:40');
  await expect(page.locator('.tl-period')).toHaveCount(2);

  // Timestamp note at the current position: on the timeline and in Notes.
  await page.getByRole('tab', { name: 'Notes' }).click();
  await page.getByRole('button', { name: 'Add note at 0:40' }).click();
  await expect(page.getByRole('dialog').getByText('At 0:40 in “Hawks full game”')).toBeVisible();
  await page.getByRole('textbox', { name: 'Note' }).fill('Weak-side help late after the restart');
  await page.getByRole('button', { name: 'Save note' }).click();
  await expect(page.getByTestId('video-notes')).toContainText('Weak-side help late');
  await expect(page.locator('.tl-notes .tl-mark')).toHaveCount(1);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-player.png` });

  // No horizontal overflow on any device.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);

  // Library card.
  await page.goto('/hoopiq');
  await expect(page.getByTestId('video-card')).toHaveCount(1);
  await expect(page.getByTestId('video-card')).toContainText('vs Hawks');
  await page.screenshot({ path: `test-results/shots/${info.project.name}-hoopiq.png` });

  // Delete: explained, then the video and its files are gone but the note stays.
  await page.getByRole('button', { name: 'Watch Hawks full game' }).click();
  await page.getByRole('tab', { name: 'Details' }).click();
  await expect(page.getByTestId('video-details')).toContainText('h264 / aac');
  await page.getByRole('button', { name: 'Delete video' }).click();
  await expect(page.getByRole('dialog')).toContainText('Notes written on this video are kept');
  await page.getByRole('dialog').getByRole('button', { name: 'Delete video' }).click();
  await expect(page.getByText('Video deleted. 1 note kept.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'HoopIQ', exact: true })).toBeVisible();
  await expect(page.getByTestId('video-card')).toHaveCount(0);
  await page.goto('/notes');
  await expect(page.getByTestId('note-list')).toContainText('Weak-side help late');
});

test('an interrupted upload resumes from where it stopped, and pauses while offline', async ({ page, context }, info) => {
  test.skip(info.project.name !== 'desktop' && info.project.name !== 'ipad-landscape', 'Upload resilience runs on desktop and iPad');
  test.setTimeout(150_000);
  await signUpWithTeam(page);
  await openHoopIQ(page, false);
  const parts = Math.ceil(statSync(GAME).size / 1048576);
  expect(parts).toBeGreaterThanOrEqual(3);

  // The connection dies after two parts: the rest fail.
  let received = 0;
  await page.route('**/api/videos/*/parts/*', async (route) => {
    if (received >= 2) return route.abort('internetdisconnected');
    received++;
    return route.continue();
  });
  await uploadFromForm(page, GAME, 'Interrupted game');
  await expect.poll(() => received, { timeout: 15_000 }).toBe(2);

  // The coach closes the app mid-upload and comes back later (the connection is restored after).
  page.on('dialog', (d) => void d.accept()); // "leave site?" while uploading
  await page.goto('/hoopiq/processing');
  await page.unroute('**/api/videos/*/parts/*');
  const c = card(page, 'Interrupted game');
  await expect(c.getByText(/Upload interrupted/)).toBeVisible();

  // A different file is refused.
  await c.getByLabel('Choose game.mp4 to resume').setInputFiles(OTHER);
  await expect(page.getByText(/different size|isn’t the same file/)).toBeVisible();

  // The same file continues; while offline it waits, then finishes when back online.
  let resumedParts = 0;
  await page.route('**/api/videos/*/parts/*', async (route) => {
    resumedParts++;
    await new Promise((r) => setTimeout(r, 700));
    return route.continue().catch(() => {});
  });
  await c.getByLabel('Choose game.mp4 to resume').setInputFiles(GAME);
  await expect(c.getByRole('button', { name: 'Pause' })).toBeVisible();
  await context.setOffline(true);
  await expect(c.getByText('Waiting for a connection…')).toBeVisible({ timeout: 15_000 });
  await context.setOffline(false);
  await expect(c.getByText('Ready to watch')).toBeVisible({ timeout: 60_000 });
  // Only the missing parts were sent again (plus retries of any cut off by going offline).
  expect(resumedParts).toBeGreaterThanOrEqual(parts - 2);
  expect(resumedParts).toBeLessThanOrEqual(parts - 2 + 3);
});
