import { test, expect } from '@playwright/test';
import { signUpWithTeam } from './helpers.ts';

test('About page: reachable from the sidebar (or More on iPhone)', async ({ page }, info) => {
  await signUpWithTeam(page);
  if (info.project.name === 'iphone') {
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'More' }).click();
    await page.getByRole('navigation', { name: 'More sections' }).getByRole('link', { name: 'About' }).click();
  } else {
    await page.getByRole('complementary', { name: 'Sidebar' }).getByRole('link', { name: 'About' }).click();
  }
  await expect(page).toHaveURL(/\/about$/);
  await expect(page.getByRole('heading', { name: 'About HoopIQ' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'About the Developer' })).toBeVisible();
  await expect(page.getByText('HoopIQ was created by a student-athlete')).toBeVisible();
  await expect(page.getByText('TRACK. ANALYZE. IMPROVE.', { exact: true })).toBeVisible();
  await expect(page.getByText('Built from a love of the game. Designed to help others improve.')).toBeVisible();
  await page.screenshot({ path: `test-results/shots/${info.project.name}-about.png`, fullPage: true });
});
