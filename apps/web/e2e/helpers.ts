import { expect, type Page } from '@playwright/test';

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
