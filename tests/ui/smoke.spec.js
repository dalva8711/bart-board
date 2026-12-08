import { test, expect } from '@playwright/test';

test('board page loads without console errors', async ({ page }) => {
  const errors = [];
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('pageerror', (err) => errors.push(err.message));

  await page.goto('/');
  await expect(page).toHaveTitle('BART Board');
  await expect(page.getByRole('heading', { name: 'BART Board' })).toBeVisible();
  expect(errors).toEqual([]);
});
