import { test, expect } from '@playwright/test';
import { signUpWithTeam, seedPlayers, createGame, player, waitSynced, deviceWritesSettled } from './helpers.ts';

test('live game: stats, undo, correction, subs, score fix, refresh recovery, periods, final box score', async ({ page }, info) => {
  test.skip(!['desktop', 'ipad-landscape'].includes(info.project.name), 'full flow runs on desktop and iPad landscape');
  await signUpWithTeam(page);
  const teamId = await seedPlayers(page, 7);
  const gameId = await createGame(page);
  const our = page.getByTestId('our-score');
  const opp = page.getByTestId('opp-score');

  // Clock runs and stops
  await page.getByTestId('clock').click();
  await expect(page.getByTestId('clock')).toHaveClass(/running/);
  await page.waitForTimeout(1300);
  await page.getByTestId('clock').click();
  await expect(page.getByTestId('clock')).toHaveClass(/stopped/);
  expect(await page.getByTestId('clock').textContent()).not.toBe('8:00');

  // Every scoring action for #1
  await player(page, 1).click();
  await expect(page.getByTestId('selected-name')).toHaveText('Maya Lopez');
  await page.getByRole('button', { name: '2PT MADE', exact: true }).click();
  await expect(our).toHaveText('2');
  await page.getByRole('button', { name: '3PT MADE', exact: true }).click();
  await expect(our).toHaveText('5');
  await page.getByRole('button', { name: 'FT MADE', exact: true }).click();
  await page.getByRole('button', { name: 'FT MISS', exact: true }).click();
  await page.getByRole('button', { name: '2PT MISS', exact: true }).click();
  await expect(our).toHaveText('6');
  await expect(page.getByTestId('selected-line')).toContainText('6 PTS');
  await expect(page.getByTestId('selected-line')).toContainText('2-3 FG');
  await expect(page.getByTestId('selected-line')).toContainText('1-2 FT');
  for (const a of ['OREB', 'DREB', 'AST', 'STL', 'BLK', 'FOUL']) await page.getByRole('button', { name: a, exact: true }).click();
  await expect(page.getByTestId('selected-line')).toContainText('2 REB');
  await expect(page.getByTestId('selected-line')).toContainText('1 PF');
  await page.getByRole('button', { name: 'Opponent +3' }).click();
  await expect(opp).toHaveText('3');
  await page.screenshot({ path: `test-results/shots/${info.project.name}-tracker.png` });

  // Turnover with type, then undo it
  await page.getByRole('button', { name: 'TO', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Bad pass' }).click();
  await expect(page.getByTestId('selected-line')).toContainText('1 TO');
  await page.getByRole('button', { name: 'Undo last action' }).click();
  await expect(page.getByTestId('selected-line')).toContainText('0 TO');

  // Correct a play: the 3 was actually by #2
  await page.getByTestId('plays').getByRole('button', { name: /#1 Maya · 3PT made/ }).click();
  await page.getByRole('dialog').getByLabel('Player').selectOption({ label: '#2 Ava Kim' });
  await page.getByRole('dialog').getByRole('button', { name: 'Save correction' }).click();
  await expect(our).toHaveText('6');
  await expect(page.getByTestId('selected-line')).toContainText('3 PTS');
  await player(page, 2).click();
  await expect(page.getByTestId('selected-line')).toContainText('3 PTS');

  // Team (unattributed) turnover
  await page.getByRole('button', { name: 'Team (unattributed)' }).click();
  await page.getByRole('button', { name: 'TO', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Shot clock violation' }).click();

  // Substitution: #1 out, #6 in
  await page.getByRole('button', { name: 'Subs' }).click();
  await page.getByRole('button', { name: 'On court #1 Maya' }).click();
  await page.getByRole('button', { name: 'Bench #6 Iris' }).click();
  await page.screenshot({ path: `test-results/shots/${info.project.name}-subs.png` });
  await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
  await expect(page.locator('.roster-list > .roster-btn').nth(4)).toHaveAccessibleName(/^#6 /);

  // Score correction (not attributed to any player)
  await our.click();
  await page.getByRole('dialog').getByRole('button', { name: '+1' }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
  await expect(our).toHaveText('7');

  // Quick note
  await page.getByRole('tab', { name: 'Notes' }).click();
  await page.getByLabel('Quick note').fill('Push the pace after defensive rebounds');
  await page.getByLabel('Note category').selectOption('offense');
  await page.getByRole('button', { name: 'Save note' }).click();
  await expect(page.getByText('Push the pace after defensive rebounds')).toBeVisible();

  // Recovery after refresh
  await deviceWritesSettled(page);
  await page.reload();
  await expect(our).toHaveText('7');
  await expect(opp).toHaveText('3');
  await expect(page.getByText('On court · 5')).toBeVisible();

  // Next period, then end game
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Start Q2' }).click();
  await expect(page.getByTestId('period')).toHaveText('Q2');
  await page.getByRole('button', { name: 'End game' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'End game' }).click();
  await expect(page.getByTestId('final-score')).toHaveText('7–3');
  await expect(page.getByText('Win')).toBeVisible();
  await expect(page.locator('table.box').first()).toBeVisible();
  await expect(page.getByText('Shot clock violation · 1')).toBeVisible();
  await expect(page.getByText('Push the pace after defensive rebounds')).toBeVisible();
  await page.screenshot({ path: `test-results/shots/${info.project.name}-game-final.png`, fullPage: true });

  // Server agrees once synced
  await waitSynced(page);
  const list = await (await page.request.get(`/api/teams/${teamId}/games`)).json();
  expect(list.games.find((g: { id: string }) => g.id === gameId)).toMatchObject({ status: 'final', ourScore: 7, oppScore: 3 });
  const g = await (await page.request.get(`/api/games/${gameId}`)).json();
  expect(g.notes).toHaveLength(1);
  const ids = g.events.map((e: { id: string }) => e.id);
  expect(new Set(ids).size).toBe(ids.length);

  // Dashboard reflects the result
  await page.goto('/');
  await expect(page.getByTestId('record')).toHaveText('1–0');
});

test('offline: track with no connection, survive a reload, then sync without duplicates', async ({ page, context }, info) => {
  test.skip(!['desktop', 'ipad-landscape'].includes(info.project.name), 'offline flow runs on desktop and iPad landscape');
  await signUpWithTeam(page);
  const teamId = await seedPlayers(page, 6);
  // Load the roster and games once online so they are cached on the device.
  await page.goto('/roster');
  await expect(page.getByText('Maya Lopez')).toBeVisible();
  const gameId = await createGame(page, 'Owls');
  await waitSynced(page);
  // Let the service worker take control so the app shell loads offline.
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null || navigator.serviceWorker?.ready.then(() => true), null, { timeout: 15000 });

  await context.setOffline(true);
  await player(page, 3).click();
  await page.getByRole('button', { name: '3PT MADE', exact: true }).click();
  await page.getByRole('button', { name: '2PT MADE', exact: true }).click();
  await page.getByRole('button', { name: 'Opponent +2' }).click();
  await expect(page.getByTestId('our-score')).toHaveText('5');
  await expect(page.getByTestId('opp-score')).toHaveText('2');
  await expect(page.getByTestId('sync-status')).toContainText('Offline');

  // Reload while offline: app shell from the service worker, game from the device database.
  await deviceWritesSettled(page);
  await page.reload();
  await expect(page.getByTestId('our-score')).toHaveText('5');
  await expect(page.getByTestId('opp-score')).toHaveText('2');
  await player(page, 3).click();
  await page.getByRole('button', { name: 'FT MADE', exact: true }).click();
  await page.getByRole('button', { name: 'Undo last action' }).click();
  await page.getByRole('button', { name: 'FT MADE', exact: true }).click();
  await expect(page.getByTestId('our-score')).toHaveText('6');
  await expect(page.getByTestId('sync-status')).toContainText(/Offline · \d+ saved on device/);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-offline.png` });

  await context.setOffline(false);
  await waitSynced(page);
  const g = await (await page.request.get(`/api/games/${gameId}`)).json();
  const active = g.events.filter((e: { voidedAt: string | null; type: string }) => !e.voidedAt && /MADE|MISS|OPP/.test(e.type));
  expect(active.map((e: { type: string }) => e.type).sort()).toEqual(['FG2_MADE', 'FG3_MADE', 'FT_MADE', 'OPP_SCORE']);
  expect(g.events.filter((e: { voidedAt: string | null }) => e.voidedAt)).toHaveLength(1); // the undone free throw is kept, voided
  const list = await (await page.request.get(`/api/teams/${teamId}/games`)).json();
  expect(list.games[0]).toMatchObject({ ourScore: 6, oppScore: 2 });
});

test('compact layouts: quick stat entry on iPhone and iPad portrait', async ({ page }, info) => {
  test.skip(!['iphone', 'ipad-portrait'].includes(info.project.name), 'compact layout check');
  await signUpWithTeam(page);
  await seedPlayers(page, 6);
  await createGame(page);
  await player(page, 2).click();
  await page.getByRole('button', { name: '3PT MADE', exact: true }).click();
  await page.getByRole('button', { name: 'DREB', exact: true }).click();
  await expect(page.getByTestId('our-score')).toHaveText('3');
  await expect(page.getByTestId('selected-line')).toContainText('1 REB');
  await page.screenshot({ path: `test-results/shots/${info.project.name}-tracker.png`, fullPage: true });
  // Open the games list: the game shows as live (recording a play starts it)
  await deviceWritesSettled(page);
  await page.goto('/games');
  await expect(page.getByText('vs Hawks')).toBeVisible();
  await expect(page.getByRole('main').getByText('LIVE', { exact: true })).toBeVisible();
});
