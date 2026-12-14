import { test, expect, type Page } from '@playwright/test';

async function signIn(page: Page, profile: string) {
  await page.goto('/auth');
  await page.getByRole('button', { name: 'Continue as ' + profile }).click();
  await expect(page).toHaveURL(/\/my-rides$/);
}

test('search, request, accept and see a confirmed booking', async ({ page }) => {
  await signIn(page, 'Aarav');
  await page.goto('/demo/find');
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
  await page.getByRole('link', { name: 'Offer a demo ride' }).click();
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
  await page.getByRole('link', { name: 'Offer a demo ride' }).click();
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
  await expect(page.getByLabel('Pickup', { exact: true })).toHaveValue('');
  await page.getByText('Other ways to set pickup', { exact: true }).click();
  await page.getByLabel('Pickup latitude').fill('18.53123');
  await page.getByLabel('Pickup longitude').fill('73.85123');
  await page.getByRole('button', { name: 'Set pickup', exact: true }).click();
  await expect(page.getByLabel('Pickup', { exact: true })).toHaveValue('Pickup pin');
  await expect(page.getByText(/Location set · 18.53123, 73.85123/)).toBeVisible();
  await page.getByRole('link', { name: 'Offer a ride', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Plan a ride to offer' })).toBeVisible();
});

test('a map pin can set a pickup without an address provider', async ({ page }) => {
  await page.route('https://tiles.openfreemap.org/styles/liberty', route => route.fulfill({ json: {
    version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#edf1ea' } }],
  }, headers: { 'Access-Control-Allow-Origin': '*' } }));
  await page.goto('/');
  const map = page.getByRole('region', { name: 'Journey map' });
  await expect(map.getByRole('button', { name: 'Zoom in' })).toBeVisible({ timeout: 16000 });
  await page.getByLabel('Pickup', { exact: true }).fill('College main gate');
  await page.getByText('Other ways to set pickup', { exact: true }).click();
  await page.getByRole('button', { name: 'Pick pickup on map' }).click();
  await map.getByRole('button', { name: 'Set pickup at map centre' }).click();
  await expect(page.getByLabel('Pickup', { exact: true })).toHaveValue('College main gate');
  await expect(page.getByText(/Location set · 18.52040, 73.85670/)).toBeVisible();
});

test('the journey planner sends selected address and pin coordinates to road routing', async ({ page }) => {
  const origin = [73.85712, 18.52471];
  const destination = [73.895, 18.548];
  await page.route('**/api/v1/bootstrap', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), roadPreview: true } });
  });
  await page.route('**/api/v1/road/places', async route => {
    expect(route.request().postDataJSON()).toEqual({ text: 'Kasba Peth' });
    await route.fulfill({ json: [{ id: 'loc-123', label: 'Kasba Peth, Pune', point: origin }] });
  });
  await page.route('**/api/v1/road/preview', async route => {
    expect(route.request().postDataJSON()).toEqual({ origin, destination });
    await route.fulfill({ json: { metres: 2864, seconds: 561, lines: [[origin, destination]], legs: [{ metres: 2864, seconds: 561 }] } });
  });
  await signIn(page, 'Aarav');
  await page.goto('/find');
  await page.getByLabel('Pickup', { exact: true }).fill('Kasba Peth');
  await page.getByRole('option', { name: 'Kasba Peth, Pune' }).click();
  await page.getByText('Other ways to set destination', { exact: true }).click();
  await page.getByLabel('Destination latitude').fill(String(destination[1]));
  await page.getByLabel('Destination longitude').fill(String(destination[0]));
  await page.getByRole('button', { name: 'Set destination', exact: true }).click();
  await page.getByRole('button', { name: 'Preview road route' }).click();
  await expect(page.getByRole('heading', { name: 'Route estimate' })).toBeVisible();
  await expect(page.getByText('2.9 km · 10 min driving')).toBeVisible();
});

test('guests can type and choose a suggestion with the keyboard before sign-in', async ({ page }) => {
  await page.route('**/api/v1/bootstrap', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), roadPreview: true } });
  });
  await page.route('**/api/v1/road/places', async route => {
    expect(route.request().postDataJSON()).toEqual({ text: 'mhtrewas' });
    await route.fulfill({ json: [
      { id: 'candidate-1', label: 'Mhatre Wasti, test result', point: [73.815,18.579] },
      { id: 'candidate-2', label: 'Mhatre Road, test result', point: [73.8151,18.5791] }
    ] });
  });
  await page.goto('/');
  const pickup = page.getByRole('combobox', { name: 'Pickup' });
  await pickup.fill('mhtrewas');
  await expect(page.getByRole('listbox', { name: 'Pickup suggestions' }).getByRole('option')).toHaveCount(2);
  await pickup.press('ArrowDown');
  await pickup.press('Enter');
  await expect(pickup).toHaveValue('Mhatre Wasti, test result');
  await expect(page.getByText(/Location set · 18.57900, 73.81500/)).toBeVisible();
});

test('a private ride draft persists after reload and can be removed', async ({ page }) => {
  await signIn(page, 'Mira');
  await page.goto('/offer/new');
  for (const [label, lat, lon] of [['Pickup','18.533','73.852'],['Destination','18.557','73.808']]) {
    await page.getByLabel(label, { exact: true }).fill(label === 'Pickup' ? 'North entrance' : 'Aundh gate');
    await page.getByText('Other ways to set ' + label.toLowerCase(), { exact: true }).click();
    await page.getByLabel(label + ' latitude').fill(lat);
    await page.getByLabel(label + ' longitude').fill(lon);
    await page.getByRole('button', { name: 'Set ' + label.toLowerCase(), exact: true }).click();
  }
  await page.getByRole('button', { name: 'Save private draft' }).click();
  await expect(page.getByText('Journey saved to your private drafts.')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'North entrance → Aundh gate' })).toBeVisible();
  await page.getByRole('button', { name: 'Load locations' }).click();
  await expect(page.getByLabel('Pickup', { exact: true })).toHaveValue('North entrance');
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'North entrance → Aundh gate' })).toHaveCount(0);
});

test('the API rejects writes from another origin and preserves API 404s', async ({ request }) => {
  const rejected = await request.post('/api/v1/auth/local', { data: { profile: 'driver' }, headers: { Origin: 'https://unrelated.example' } });
  expect(rejected.status()).toBe(403);
  const missing = await request.get('/api/v1/unknown');
  expect(missing.status()).toBe(404);
  expect(missing.headers()['content-type']).toContain('application/json');
  const origin = 'http://127.0.0.1:4320';
  const geocoder = await request.post('/api/v1/road/places', { data: { text: 'Kasba' }, headers: { Origin: origin } });
  expect(geocoder.status()).toBe(503);
  const foreignGeocoder = await request.post('/api/v1/road/places', { data: { text: 'Kasba' }, headers: { Origin: 'https://unrelated.example' } });
  expect(foreignGeocoder.status()).toBe(403);
  const route = await request.post('/api/v1/road/preview', { data: { origin: [73.82,18.54], destination: [73.85,18.57] }, headers: { Origin: origin } });
  expect(route.status()).toBe(401);
});
