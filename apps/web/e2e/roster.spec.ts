import { test, expect, type Page } from '@playwright/test';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;

async function signUpWithTeam(page: Page, shot?: string) {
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

async function addPlayer(page: Page, first: string, last: string, num: string, pos?: string) {
  await page.getByRole('button', { name: 'Add player' }).first().click();
  const dlg = page.getByRole('dialog', { name: 'Add player' });
  await dlg.getByLabel('First name').fill(first);
  await dlg.getByLabel('Last name').fill(last);
  await dlg.getByLabel('Jersey #').fill(num);
  if (pos) await dlg.getByLabel('Position').selectOption(pos);
  await dlg.getByRole('button', { name: 'Save player' }).click();
}

test('sign up, create team, manage roster', async ({ page }, info) => {
  await signUpWithTeam(page, `test-results/shots/${info.project.name}-auth.png`);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-dashboard-empty.png` });

  // Navigation: sidebar on desktop/iPad, bottom nav on iPhone
  const isPhone = info.project.name === 'iphone';
  await expect(page.locator(isPhone ? '.bottom-nav' : '.sidebar')).toBeVisible();
  await expect(page.locator(isPhone ? '.sidebar' : '.bottom-nav')).toBeHidden();
  if (isPhone) {
    await page.locator('.bottom-nav').getByRole('link', { name: 'More' }).click();
    await page.getByRole('navigation', { name: 'More sections' }).getByRole('link', { name: 'Roster' }).click();
  } else {
    await page.locator('.sidebar').getByRole('link', { name: 'Roster' }).click();
  }
  await expect(page.getByRole('heading', { name: 'Roster', exact: true })).toBeVisible();

  await addPlayer(page, 'Maya', 'Lopez', '23', 'PG');
  await expect(page.getByRole('main').getByText('Maya Lopez', { exact: true })).toBeVisible();
  await addPlayer(page, 'Ava', 'Kim', '5', 'SF');
  await expect(page.getByRole('main').getByText('Ava Kim', { exact: true })).toBeVisible();

  // Duplicate jersey is refused with a clear message, and the form stays open
  await addPlayer(page, 'Zoe', 'Ng', '23');
  await expect(page.getByRole('alert')).toContainText('Maya Lopez');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

  // Client-side validation
  await addPlayer(page, 'Bad', 'Number', '7a');
  await expect(page.getByRole('alert')).toContainText('Jersey');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await page.screenshot({ path: `test-results/shots/${info.project.name}-roster.png` });

  // Edit: jersey change keeps identity
  await page.getByRole('main').getByText('Ava Kim', { exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Ava Kim' })).toBeVisible();
  const url = page.url();
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('dialog').getByLabel('Jersey #').fill('15');
  await page.getByRole('dialog').getByRole('button', { name: 'Save player' }).click();
  await expect(page.getByText('#15 · SF')).toBeVisible();
  expect(page.url()).toBe(url);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-player.png` });

  // Archive → appears under Archived → restore
  await page.getByRole('button', { name: 'Archive' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Archive' }).click();
  await expect(page.getByText('Archived', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByText('Active', { exact: true })).toBeVisible();

  // Delete (no game history → allowed)
  await page.getByRole('button', { name: 'Delete player' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('heading', { name: 'Roster' })).toBeVisible();
  await expect(page.getByRole('main').getByText('Ava Kim', { exact: true })).toHaveCount(0);

  // Session survives a reload
  await page.reload();
  await expect(page.getByRole('main').getByText('Maya Lopez', { exact: true })).toBeVisible();
});

test('settings: team format, seasons, theme, sign out', async ({ page }, info) => {
  await signUpWithTeam(page);
  await page.goto('/settings');
  await page.getByLabel('Game format').selectOption('2');
  await page.getByLabel('Minutes per period').fill('16');
  await page.getByRole('button', { name: 'Save team' }).click();
  await expect(page.getByText('Team settings saved')).toBeVisible();

  await page.getByLabel('New season name').fill('Summer League');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByText('Season added and set as current')).toBeVisible();

  await page.getByRole('button', { name: 'Light' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.screenshot({ path: `test-results/shots/${info.project.name}-settings-light.png`, fullPage: true });
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  await page.goto('/');
  await expect(page.getByText('2×16′')).toBeVisible();
  await expect(page.getByRole('main').getByText('Summer League')).toBeVisible();

  await page.goto('/settings');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' }).first()).toBeVisible();
});
