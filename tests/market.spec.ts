import { test, expect, type Page } from '@playwright/test';

async function signIn(page: Page, profile: string) {
  await page.goto('/auth');
  await page.getByRole('button', { name: 'Continue as ' + profile }).click();
  await expect(page).toHaveURL(/\/my-rides$/);
}

test('search, request, accept and see a confirmed booking', async ({ page }) => {
  await signIn(page, 'Aarav');
  await page.goto('/find');
  await page.getByRole('button', { name: 'Search rides' }).click();
  await expect(page.getByRole('heading', { name: 'Available rides' })).toBeVisible();
  await page.getByRole('button', { name: 'Request seat' }).first().click();
  await expect(page.getByText('Request sent.', { exact: false })).toBeVisible();
  await signIn(page, 'Mira');
  await page.getByRole('link', { name: 'Inbox' }).click();
  await page.getByRole('button', { name: 'Accept request' }).click();
  await expect(page.getByText('confirmed', { exact: true })).toBeVisible();
  await signIn(page, 'Aarav');
  await expect(page.getByText('confirmed', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Booking details' }).click();
  await expect(page.getByRole('heading', { name: 'Journey details' })).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Cancel booking' }).click();
  await expect(page.getByText('cancelled', { exact: true })).toBeVisible();
});

test('an approved driver previews and publishes a community-only journey', async ({ page }) => {
  await signIn(page, 'Mira');
  await page.getByRole('link', { name: 'Offer a ride' }).click();
  await page.getByLabel('General Platform').uncheck();
  await page.getByLabel('Pune Campus Commuters').check();
  await page.getByRole('button', { name: 'Preview journey' }).click();
  await expect(page.getByRole('button', { name: 'Publish ride' })).toBeEnabled();
  await page.getByRole('button', { name: 'Publish ride' }).click();
  await expect(page.getByRole('heading', { name: 'Journey itinerary' })).toBeVisible();
  const privateUrl = page.url();
  await signIn(page, 'Aarav');
  await page.goto(privateUrl);
  await expect(page.getByRole('alert')).toHaveText('This item is unavailable.');
});

test('a driver can publish a weekly schedule and cancel just the selected departure', async ({ page }) => {
  await signIn(page, 'Mira');
  await page.getByRole('link', { name: 'Offer a ride' }).click();
  const local = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
  await page.getByLabel('Departure').fill(local.format(Date.now() + 3 * 86400000).replace(' ', 'T'));
  await page.getByLabel('Repeat weekly').check();
  await page.getByRole('button', { name: 'Preview journey' }).click();
  await page.getByRole('button', { name: 'Publish recurring rides' }).click();
  await expect(page.getByText('This departure belongs to a recurring schedule.')).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Cancel this departure' }).click();
  await expect(page.getByText('cancelled', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'My rides' }).first().click();
  await expect(page.getByText(/published · Recurring/).first()).toBeVisible();
});

test('mobile layout fits a 320px viewport and the finder works by keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Carpool in Pune' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Safar Sathi', exact: true })).toBeVisible();
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', '/safar-sathi.png');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.getByRole('button', { name: 'Swap pickup and destination' }).click();
  await expect(page.getByLabel('Pickup', { exact: true })).toHaveValue('coep');
  await page.getByRole('button', { name: 'Search rides' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome to SafarSathi' })).toBeVisible();
});

test('the API rejects writes from another origin and preserves API 404s', async ({ request }) => {
  const rejected = await request.post('/api/v1/auth/local', { data: { profile: 'driver' }, headers: { Origin: 'https://unrelated.example' } });
  expect(rejected.status()).toBe(403);
  const missing = await request.get('/api/v1/unknown');
  expect(missing.status()).toBe(404);
  expect(missing.headers()['content-type']).toContain('application/json');
});
