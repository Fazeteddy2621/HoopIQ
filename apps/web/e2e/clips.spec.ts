import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { signUpWithTeam, clipFixture, uploadVideo } from './helpers.ts';

/**
 * Clips without AI: make clips on a video's Clips tab, group them in user-named folders, reorder,
 * share a folder by link (opened signed out, plays only the clips, downloads), turn the link off,
 * and build + export a reel from hand-made clips.
 */
const CLIP = clipFixture();

async function makeClip(page: Page, videoId: string, atMs: number, title: string) {
  await page.goto(`/hoopiq/videos/${videoId}?tab=clips&t=${atMs}`);
  await expect(page.getByRole('heading', { name: new RegExp(`Make a clip at 0:${String(atMs / 1000).padStart(2, '0')}`) })).toBeVisible({ timeout: 15_000 });
  await page.getByLabel('Clip title').fill(title);
  await page.getByRole('button', { name: 'Save clip' }).click();
  await expect(page.getByTestId('video-clips').getByText(title)).toBeVisible();
}

test('clips → folders → share link → reel, all without AI', async ({ page, browser }, info) => {
  test.setTimeout(180_000);
  await signUpWithTeam(page);
  const teamId = (await (await page.request.get('/api/teams')).json()).teams[0].id as string;
  const videoId = await uploadVideo(page, teamId, null, CLIP, 'Scrimmage film');

  await makeClip(page, videoId, 10_000, 'Corner three');
  await makeClip(page, videoId, 25_000, 'Charge taken');

  // Clips tab: put "Charge taken" in a new folder, then "Corner three" in the same one.
  const row = (t: string) => page.getByTestId('video-clips').locator('li', { hasText: t });
  await row('Charge taken').getByRole('button', { name: 'Add Charge taken to a folder' }).click();
  await page.getByLabel('New folder').fill('Defense film');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByText('Folder “Defense film” created')).toBeVisible();
  await row('Corner three').getByRole('button', { name: 'Add Corner three to a folder' }).click();
  await page.getByTestId('folder-choices').getByRole('button', { name: 'Add to Defense film' }).click();
  await expect(page.getByText('Added to “Defense film”')).toBeVisible();

  // Highlights lists the folder; open it, rename and reorder.
  await page.goto('/hoopiq/highlights');
  await expect(page.getByTestId('folders')).toContainText('2 clips');
  await page.getByTestId('folders').getByRole('link', { name: /Defense film/ }).click();
  const items = page.getByTestId('folder-clips').locator('li');
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText('Charge taken');
  await page.getByRole('button', { name: 'Move Corner three up' }).click();
  await expect(items.nth(0)).toContainText('Corner three');
  await page.getByRole('button', { name: 'Rename' }).click();
  await page.getByLabel('Folder name').fill('For families');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'For families' })).toBeVisible();

  // Share the folder.
  await page.getByRole('button', { name: 'Share folder' }).click();
  await expect(page.getByRole('note')).toContainText('never the full game video');
  await page.getByRole('radio', { name: '1 day' }).click();
  await page.getByRole('button', { name: 'Create link' }).click();
  await expect(page.getByTestId('share-ready')).toBeVisible({ timeout: 60_000 });
  const url = await page.getByTestId('share-url').inputValue();
  expect(url).toMatch(/\/s\/[A-Za-z0-9_-]{43}$/);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-share-modal.png` });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('shared-links')).toContainText('For families');

  // Someone without an account opens it.
  const guest = await browser.newContext({ baseURL: info.project.use.baseURL, viewport: info.project.use.viewport ?? undefined });
  const g = await guest.newPage();
  await g.goto(new URL(url).pathname);
  await expect(g.getByRole('heading', { name: 'For families' })).toBeVisible();
  await expect(g.getByTestId('share-chapters').locator('li')).toHaveCount(2);
  await expect(g.getByTestId('share-chapters').locator('li').first()).toContainText('Corner three');
  await expect.poll(() => g.getByTestId('share-video').evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 20_000 }).toBeGreaterThan(0);
  const dur = await g.getByTestId('share-video').evaluate((v: HTMLVideoElement) => v.duration);
  expect(dur).toBeGreaterThan(15); // two 9 s clips (6 s before + 3 s after)…
  expect(dur).toBeLessThan(21); // …not the 40 s recording
  await g.getByTestId('share-chapters').getByRole('button', { name: /Charge taken/ }).click();
  await expect.poll(() => g.getByTestId('share-video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThanOrEqual(8.9);
  const dl = await g.request.get(`${new URL(url).pathname.replace('/s/', '/api/public/shares/')}/video?download=1`);
  expect(dl.headers()['content-disposition']).toContain('For families.mp4');
  const file = path.join(path.dirname(CLIP), `share-${info.project.name}.mp4`);
  writeFileSync(file, await dl.body());
  const probed = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString());
  expect(probed).toBeCloseTo(dur, 0);
  await g.screenshot({ path: `test-results/shots/${info.project.name}-share-page.png` });

  // The coach turns the link off: it stops working for the guest.
  await page.getByRole('button', { name: 'Turn off link For families' }).click();
  await page.getByRole('button', { name: 'Turn off link', exact: true }).click();
  await expect(page.getByTestId('shared-links')).not.toContainText('For families');
  await g.reload();
  await expect(g.getByTestId('share-gone')).toContainText('not available');
  await guest.close();

  // A reel from hand-made clips, exported to MP4.
  await page.goto('/hoopiq/highlights');
  await page.getByRole('button', { name: 'Create reel' }).click();
  await expect(page.getByTestId('reel-items').locator('li')).toHaveCount(2);
  await page.getByRole('button', { name: 'Export MP4' }).click();
  const reelId = page.url().split('/').pop()!;
  await expect.poll(async () => (await (await page.request.get(`/api/reels/${reelId}`)).json()).reel.exportStatus, { timeout: 90_000 }).toBe('ready');
  expect((await page.request.get(`/api/reels/${reelId}/download`)).headers()['content-type']).toBe('video/mp4');
});
