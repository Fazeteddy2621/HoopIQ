import { test, expect, type Page } from '@playwright/test';
import { signUpWithTeam, seedPlayers, seedFinalGame, readDownload, waitSynced, deviceWritesSettled } from './helpers.ts';

/**
 * Two final games with known numbers:
 *   Hawks (W 7–4): Maya 3PT + 2PT (5), Ava 2/2 FT (2), Ava 2 AST, Zoe 1 AST, Maya bad pass, team shot-clock TO
 *   Owls  (L 4–6): Ava 3PT + FT (4), Maya 0/2 2PT, Zoe 2 AST, Ava lost ball
 * Season: 1–1, 5.5 PPG. Ava 6 pts (3.0/g) leads scoring; Zoe 3 AST leads assists; Maya 3P 1-1.
 */
async function seedSeason(page: Page) {
  const teamId = await seedPlayers(page, 6);
  const hawks = await seedFinalGame(page, teamId, 'Hawks', '2026-11-01', [
    { type: 'FG3_MADE', player: 1 }, { type: 'FG2_MADE', player: 1 }, { type: 'FT_MADE', player: 2 }, { type: 'FT_MADE', player: 2 },
    { type: 'AST', player: 2 }, { type: 'AST', player: 2 }, { type: 'AST', player: 3 },
    { type: 'TOV', player: 1, turnoverType: 'bad_pass' }, { type: 'TOV', turnoverType: 'shot_clock' },
    { type: 'OPP_SCORE', value: 2 }, { type: 'OPP_SCORE', value: 2, period: 3 },
  ]);
  const owls = await seedFinalGame(page, teamId, 'Owls', '2026-11-08', [
    { type: 'FG3_MADE', player: 2 }, { type: 'FT_MADE', player: 2 }, { type: 'FG2_MISS', player: 1 }, { type: 'FG2_MISS', player: 1 },
    { type: 'AST', player: 3 }, { type: 'AST', player: 3 }, { type: 'TOV', player: 2, turnoverType: 'lost_ball' },
    { type: 'OPP_SCORE', value: 3 }, { type: 'OPP_SCORE', value: 3, period: 2 },
  ]);
  return { teamId, hawks, owls };
}

const firstRowName = (page: Page) => page.getByTestId('leaderboard').locator('tbody tr').first().locator('td').first();

test('season statistics, leaderboards, comparisons, exports and the season report', async ({ page }, info) => {
  test.skip(!['desktop', 'ipad-landscape'].includes(info.project.name), 'full analytics flow on desktop and iPad landscape');
  await signUpWithTeam(page);
  await seedSeason(page);

  await page.goto('/stats');
  const tiles = page.getByTestId('team-tiles');
  await expect(tiles).toContainText('1–1');
  await expect(tiles).toContainText('50%');
  await expect(tiles).toContainText('5.5');
  await expect(tiles).toContainText('Allowing 5.0');
  // Team 3P: Maya 1-1 + Ava 1-1 → 2-2, 100%; FT 3-3
  await expect(tiles.locator('.stat-tile', { hasText: '3P%' })).toContainText('2-2');

  // Leaderboard: default points per game → Ava (3.0) first; sort by assists → Zoe
  await expect(firstRowName(page)).toHaveText('#2 Ava Kim');
  await page.getByRole('button', { name: 'Sort by Assists' }).click();
  await expect(firstRowName(page)).toHaveText('#3 Zoe Ng');
  await page.getByRole('button', { name: 'Totals' }).click();
  await expect(page.getByTestId('leaderboard').locator('tbody tr').first().locator('td.lead')).toHaveText('3');
  // FG% shows the sample size (makes-attempts)
  await page.getByRole('button', { name: 'Sort by Field goal percentage' }).click();
  await expect(page.getByTestId('leaderboard').locator('tbody tr', { hasText: 'Maya Lopez' }).locator('td.lead')).toContainText('50.0%2-4');

  // Period report and turnover report
  await expect(page.getByTestId('period-table')).toContainText('Q3');
  await expect(page.getByTestId('turnover-types')).toContainText('Bad pass');
  await expect(page.getByTestId('turnover-types').locator('tr.total')).toContainText('3');

  // Compare players and games
  await page.getByLabel('First player').selectOption({ label: '#1 Maya Lopez' });
  await page.getByLabel('Second player').selectOption({ label: '#2 Ava Kim' });
  await expect(page.getByRole('table', { name: '#1 Maya Lopez compared with #2 Ava Kim' })).toContainText('Points / game');
  await page.getByLabel('First game').selectOption({ index: 1 });
  await page.getByLabel('Second game').selectOption({ index: 2 });
  await expect(page.getByRole('table', { name: /vs Hawks compared with .*vs Owls/ })).toContainText('7–4');

  // Chart: hover shows a tooltip; table view lists the same numbers
  const plot = page.locator('.chart-plot').first();
  const box = (await plot.boundingBox())!;
  await page.mouse.move(box.x + box.width - 60, box.y + box.height / 2);
  await expect(page.locator('.chart-tip')).toContainText('Opponent');
  await page.screenshot({ path: `test-results/shots/${info.project.name}-stats.png`, fullPage: true });
  await page.locator('figure.chart').getByRole('button', { name: 'Table' }).click();
  await expect(page.locator('figure.chart table')).toContainText('vs Owls');

  // CSV export
  const csv = await readDownload(page, () => page.getByRole('button', { name: 'Stats CSV' }).click());
  expect(csv.name).toMatch(/\.csv$/);
  const lines = csv.text.replace(/^﻿/, '').trim().split('\r\n');
  expect(lines[0]).toMatch(/^#,Player,GP,GS,MIN,MPG,PTS/);
  expect(lines.find((l) => l.startsWith('2,Ava Kim'))).toMatch(/^2,Ava Kim,2,2,/);
  expect(lines.at(-1)).toMatch(/^,Team totals,2,/);
  const tov = await readDownload(page, () => page.getByRole('button', { name: 'Turnovers CSV' }).click());
  expect(tov.text).toContain('Bad pass');

  // Season report → print / PDF
  await page.getByRole('link', { name: 'Season report' }).click();
  await expect(page.getByTestId('report')).toContainText('Team season report');
  await expect(page.getByTestId('report')).toContainText('Quarter report');
  await expect(page.getByTestId('report')).toContainText('Turnover report');
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByRole('button', { name: 'Print / Save as PDF' })).toBeHidden();
  // Nothing may overflow the printed page width
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-season-report-print.png`, fullPage: true });
  if (info.project.name === 'desktop') {
    const pdf = await page.pdf({ format: 'Letter', printBackground: true, preferCSSPageSize: true, path: 'test-results/shots/season-report.pdf' });
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
    expect(pdf.length).toBeGreaterThan(20_000);
  }
  await page.emulateMedia({ media: 'screen' });
});

test('player profile, game history editing, notes with search and filters, reports', async ({ page, context }, info) => {
  test.skip(!['desktop', 'ipad-landscape'].includes(info.project.name), 'profile + notes flow on desktop and iPad landscape');
  await signUpWithTeam(page);
  const { hawks } = await seedSeason(page);

  // Player profile: season line, game log, trend, notes
  await page.goto('/roster');
  await page.getByText('Maya Lopez').click();
  const tiles = page.getByTestId('player-tiles');
  await expect(tiles.locator('.stat-tile', { hasText: 'Points / game' })).toContainText('2.5');
  await expect(tiles.locator('.stat-tile', { hasText: 'FG%' })).toContainText('2-4');
  await expect(page.getByTestId('game-log').locator('tbody tr')).toHaveCount(3); // 2 games + season row
  await expect(page.getByTestId('game-log').locator('tr.total')).toContainText('Season (2 GP)');
  const log = await readDownload(page, () => page.getByRole('button', { name: 'Game log CSV' }).click());
  expect(log.text).toContain('vs Hawks,W,7-4');
  await page.getByRole('button', { name: 'Add note' }).click();
  await page.getByLabel('Note', { exact: true }).fill('Finishing well at the rim; work on the left hand');
  await page.getByRole('button', { name: 'Save note' }).click();
  await expect(page.getByTestId('note-list')).toContainText('Finishing well at the rim');
  await waitSynced(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-player-profile.png`, fullPage: true });
  await page.getByRole('link', { name: 'Season report' }).click();
  await expect(page.getByTestId('report')).toContainText('Player season report');
  await expect(page.getByTestId('report')).toContainText('Finishing well at the rim');

  // Game history: edit details (works through the outbox) and the game report
  await page.goto(`/games/${hawks}`);
  await page.getByRole('button', { name: 'Details' }).click();
  await page.getByLabel('Opponent').fill('Hawks Academy');
  await page.getByLabel('Location').fill('Central Arena');
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(page.getByRole('heading', { name: 'vs Hawks Academy' })).toBeVisible();
  await waitSynced(page);
  const g = await (await page.request.get(`/api/games/${hawks}`)).json();
  expect(g.game).toMatchObject({ opponent: 'Hawks Academy', location: 'Central Arena', version: 2 });
  const box = await readDownload(page, () => page.getByRole('button', { name: 'CSV' }).click());
  expect(box.text).toContain('Final score,,,,7,Opponent 4');
  await page.getByRole('link', { name: 'Report' }).click();
  await expect(page.getByTestId('report')).toContainText('Team game report');
  await expect(page.getByTestId('report')).toContainText('Shot clock violation');
  await page.getByRole('link', { name: '#1 Maya' }).click();
  await expect(page.getByTestId('report')).toContainText('Player game report');
  await expect(page.getByTestId('report')).toContainText('Turnover (Bad pass)');

  // Notes: create (also offline), search, filter, edit, delete
  await page.goto('/notes');
  await expect(page.getByTestId('note-list')).toContainText('Finishing well at the rim');
  await page.getByRole('button', { name: 'New note' }).click();
  await page.getByLabel('Note', { exact: true }).fill('Box out on every free throw');
  await page.getByLabel('Category').last().selectOption('rebounding');
  await page.getByRole('button', { name: 'Save note' }).click();
  await expect(page.getByTestId('note-list')).toContainText('Box out on every free throw');

  await context.setOffline(true);
  await page.getByRole('button', { name: 'New note' }).click();
  await page.getByLabel('Note', { exact: true }).fill('Written offline: press after made baskets');
  await page.getByRole('button', { name: 'Save note' }).click();
  const offlineNote = page.locator('.note', { hasText: 'Written offline' });
  await expect(offlineNote).toContainText('Not synced');
  await deviceWritesSettled(page);
  await context.setOffline(false);
  await waitSynced(page);
  await expect(offlineNote).not.toContainText('Not synced');

  await page.getByLabel('Search notes').fill('free throw');
  await expect(page.locator('.note')).toHaveCount(1);
  await page.getByLabel('Search notes').fill('');
  await page.getByLabel('Category', { exact: true }).selectOption('player_observation');
  await expect(page.locator('.note')).toHaveCount(1);
  await expect(page.locator('.note')).toContainText('Finishing well');
  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(page.locator('.note')).toHaveCount(3);

  const target = page.locator('.note', { hasText: 'Box out' });
  await target.getByRole('button', { name: 'Edit note' }).click();
  await page.getByLabel('Note', { exact: true }).fill('Box out on every free throw — both ends');
  await page.getByRole('button', { name: 'Save note' }).click();
  await expect(page.locator('.note', { hasText: 'both ends' })).toBeVisible();
  await page.locator('.note', { hasText: 'Written offline' }).getByRole('button', { name: 'Delete note' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete note' }).click();
  await expect(page.locator('.note')).toHaveCount(2);
  const notesCsv = await readDownload(page, () => page.getByRole('button', { name: 'CSV' }).click());
  expect(notesCsv.text).toContain('both ends');
  expect(notesCsv.text).not.toContain('Written offline');
  await page.screenshot({ path: `test-results/shots/${info.project.name}-notes.png`, fullPage: true });

  // Dashboard: averages, recent performances, recent notes
  await page.goto('/');
  await expect(page.getByTestId('team-averages')).toContainText('100.0%'); // team 3P% 2-2
  await expect(page.getByText('Recent performances')).toBeVisible();
  await expect(page.locator('.note').first()).toBeVisible();
  await page.screenshot({ path: `test-results/shots/${info.project.name}-dashboard.png`, fullPage: true });
});

test('compact layouts: statistics and notes on iPhone and iPad portrait', async ({ page }, info) => {
  test.skip(!['iphone', 'ipad-portrait'].includes(info.project.name), 'compact layout check');
  await signUpWithTeam(page);
  await seedSeason(page);
  await page.reload(); // games were seeded through the API, not this device: start from fresh data
  if (info.project.name === 'iphone') {
    await page.locator('.bottom-nav').getByRole('link', { name: 'Stats' }).click();
  } else {
    await page.locator('.sidebar').getByRole('link', { name: 'Statistics' }).click();
  }
  await expect(firstRowName(page)).toHaveText('#2 Ava Kim');
  await page.screenshot({ path: `test-results/shots/${info.project.name}-stats.png`, fullPage: true });
  if (info.project.name === 'iphone') {
    await page.locator('.bottom-nav').getByRole('link', { name: 'More' }).click();
    await page.getByRole('navigation', { name: 'More sections' }).getByRole('link', { name: 'Notes' }).click();
  } else {
    await page.locator('.sidebar').getByRole('link', { name: 'Notes' }).click();
  }
  await expect(page.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible();
  await page.goto('/reports/season');
  await expect(page.getByTestId('report')).toContainText('Team season report');
  await page.screenshot({ path: `test-results/shots/${info.project.name}-season-report.png`, fullPage: true });
});
