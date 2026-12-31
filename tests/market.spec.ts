import { test, expect, type Page } from '@playwright/test';

async function signIn(page: Page, profile: string) {
  await page.goto('/auth');
  await page.getByRole('checkbox', { name: /I agree to the Terms of Service/ }).check();
  await page.getByRole('button', { name: 'Continue as ' + profile }).click();
  await expect(page).toHaveURL(/\/my-rides$/);
}

test('overlapping guest bootstrap requests do not return signed-in account data', async ({ page, request }) => {
  await signIn(page, 'Aarav');
  const responses = await Promise.all(Array.from({ length: 16 }, (_, index) =>
    (index % 2 ? page.request : request).get('/api/v1/bootstrap')));
  for (const [index, response] of responses.entries()) {
    expect(response.ok()).toBe(true);
    expect(response.headers()['cache-control']).toBe('no-store');
    const data = await response.json();
    if (index % 2) expect(data.actor?.name).toBe('Aarav Mehta');
    else expect(data.actor).toBeNull();
  }
});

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
  await expect(page.getByRole('heading', { name: 'Find a ride' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'RideNSync', exact: true })).toBeVisible();
  await expect(page).toHaveTitle(/RideNSync/);
  await expect.poll(() => page.locator('.brand img').evaluateAll(images => images.every(image => (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', '/ridensync.png');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.getByLabel('Search country').selectOption('in');
  await expect(page.getByLabel('Pickup', { exact: true })).toHaveValue('');
  await page.locator('.address-field').nth(0).getByText('Enter coordinates',{exact:true}).click();
  await page.getByLabel('Pickup latitude').fill('18.53123');
  await page.getByLabel('Pickup longitude').fill('73.85123');
  await page.getByRole('button', { name: 'Set pickup', exact: true }).click();
  await expect(page.getByLabel('Pickup', { exact: true })).toHaveValue('Pickup pin');
  await expect(page.getByRole('combobox', { name: 'Pickup' })).toHaveAccessibleDescription('Pin set · Lat 18.531230 · Lng 73.851230');
  await page.locator('.address-field').nth(1).getByText('Enter coordinates',{exact:true}).click();
  await page.getByLabel('Destination latitude').fill('18.55840');
  await page.getByLabel('Destination longitude').fill('73.81295');
  await page.getByRole('button', { name: 'Set destination', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Destination' })).toHaveAccessibleDescription('Pin set · Lat 18.558400 · Lng 73.812950');
  const addressBoxes = page.locator('.address-box');
  await expect(addressBoxes.nth(0).getByRole('status')).toBeVisible();
  await expect(addressBoxes.nth(1).getByRole('status')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.getByRole('link', { name: 'Offer a ride', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Plan a ride to offer' })).toBeVisible();
});

test('a map pin can set a pickup without an address provider', async ({ page }) => {
  await page.setViewportSize({width:390,height:844});
  await page.route('https://tiles.openfreemap.org/styles/liberty', route => route.fulfill({ json: {
    version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#edf1ea' } }],
  }, headers: { 'Access-Control-Allow-Origin': '*' } }));
  await page.goto('/');
  await page.getByLabel('Search country').selectOption('in');
  const map = page.getByRole('region', { name: 'Journey map' });
  await expect(map.getByRole('button', { name: 'Zoom in' })).toBeVisible({ timeout: 16000 });
  const canvas=map.locator('canvas.maplibregl-canvas');
  const canvasSize=()=>canvas.evaluate(element=>({width:(element as HTMLCanvasElement).width,height:(element as HTMLCanvasElement).height}));
  const dimensions=await canvasSize();
  await page.getByLabel('Pickup', { exact: true }).fill('College main gate');
  await page.locator('.address-field').nth(0).getByText('Enter coordinates',{exact:true}).click();
  await page.getByRole('button', { name: 'Pick pickup on map' }).click();
  expect(await canvasSize()).toEqual(dimensions);
  await map.getByRole('button', { name: 'Set pickup at map centre' }).click();
  expect(await canvasSize()).toEqual(dimensions);
  await expect(page.getByLabel('Pickup', { exact: true })).toHaveValue('College main gate');
  await expect(page.getByText(/Pin set · Lat/)).toBeVisible();
  const latitude=Number(await page.getByLabel('Pickup latitude').inputValue());
  const longitude=Number(await page.getByLabel('Pickup longitude').inputValue());
  expect(latitude).toBeGreaterThan(6);
  expect(latitude).toBeLessThan(37);
  expect(longitude).toBeGreaterThan(68);
  expect(longitude).toBeLessThan(98);
});

test('refining either search result updates its coordinates and the road routing request', async ({ page }) => {
  const places = {
    'Kasba Peth': { id: 'loc-123', label: 'Kasba Peth, Pune', point: [73.85712, 18.52471] },
    'Yerawada': { id: 'loc-456', label: 'Yerawada, Pune', point: [73.895, 18.548] },
  };
  await page.route('https://tiles.openfreemap.org/styles/liberty', route => route.fulfill({ json: {
    version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#edf1ea' } }],
  }, headers: { 'Access-Control-Allow-Origin': '*' } }));
  await page.route('**/api/v1/bootstrap', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), roadPreview: true } });
  });
  await page.route('**/api/v1/road/places', async route => {
    const { text } = route.request().postDataJSON() as { text: keyof typeof places };
    expect(places[text]).toBeDefined();
    await route.fulfill({ json: [places[text]] });
  });
  let latestRoute: {origin:number[];destination:number[]}|undefined;
  await page.route('**/api/v1/road/preview', async route => {
    latestRoute=route.request().postDataJSON();
    const {origin,destination}=latestRoute!;
    await route.fulfill({ json: { metres: 2864, seconds: 561, lines: [[origin,destination]], legs: [{ metres: 2864, seconds: 561 }] } });
  });
  await signIn(page, 'Aarav');
  await page.goto('/find');
  await page.getByLabel('Search country').selectOption('in');
  const map = page.getByRole('region', { name: 'Journey map' });
  await expect(map.getByRole('button', { name: 'Zoom in' })).toBeVisible({ timeout: 16000 });
  for (const [slot, text] of [['Pickup', 'Kasba Peth'], ['Destination', 'Yerawada']] as const) {
    await page.getByRole('combobox', { name: slot }).fill(text);
    await page.getByRole('option', { name: places[text].label }).click();
    await page.locator('.address-field').filter({has:page.getByRole('combobox',{name:slot,exact:true})}).getByText('Enter coordinates',{exact:true}).click();
    await expect(page.getByLabel(slot + ' latitude')).toHaveValue(String(places[text].point[1]));
    await expect(page.getByLabel(slot + ' longitude')).toHaveValue(String(places[text].point[0]));
  }
  async function refinePin(slot: 'Pickup' | 'Destination', original: number[]) {
    await page.getByRole('button', { name: 'Pick ' + slot.toLowerCase() + ' on map' }).click();
    await expect(page.getByRole('button', { name: /Preview road route|Calculating|View route on map/ })).toBeDisabled();
    const canvas = map.locator('canvas');
    const size = await canvas.boundingBox();
    if (!size) throw new Error('Map canvas is unavailable');
    await canvas.click({ position: { x: size.width / 2 + 48, y: size.height / 2 + 35 } });
    await expect(map.getByRole('button', { name: /at map centre/ })).toHaveCount(0);
    const longitude = Number(await page.getByLabel(slot + ' longitude').inputValue());
    const latitude = Number(await page.getByLabel(slot + ' latitude').inputValue());
    expect(longitude).not.toBe(original[0]);
    expect(latitude).not.toBe(original[1]);
    expect(Math.abs(longitude - original[0])).toBeLessThan(.003);
    expect(Math.abs(latitude - original[1])).toBeLessThan(.003);
    await expect(page.getByRole('combobox', { name: slot })).toHaveAccessibleDescription(
      'Pin set · Lat ' + latitude.toFixed(6) + ' · Lng ' + longitude.toFixed(6));
    return [longitude, latitude];
  }
  const origin = await refinePin('Pickup', places['Kasba Peth'].point);
  await expect(page.getByLabel('Destination latitude')).toHaveValue(String(places.Yerawada.point[1]));
  const destination = await refinePin('Destination', places.Yerawada.point);
  await expect(page.getByLabel('Pickup longitude')).toHaveValue(String(origin[0]));
  await expect(page.getByRole('combobox', { name: 'Pickup' })).toHaveValue(places['Kasba Peth'].label);
  await expect(page.getByRole('combobox', { name: 'Destination' })).toHaveValue(places.Yerawada.label);
  await expect.poll(()=>latestRoute).toEqual({origin,destination});
  await expect(page.getByRole('heading', { name: 'Route estimate' })).toBeVisible();
  await expect(page.getByText('2.9 km · 10 min driving')).toBeVisible();
});

test.describe('country-scoped search',()=>{
test.use({timezoneId:'Asia/Kolkata',locale:'en-US'});
test('India is selected locally and guests can switch to US addresses', async ({ page }) => {
  await page.route('**/api/v1/bootstrap', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), roadPreview: true } });
  });
  await page.route('**/api/v1/road/places', async route => {
    expect(route.request().postDataJSON()).toEqual({ text: '1625 H St Washington',country:'us' });
    await route.fulfill({ json: [
      { id: 'candidate-1', label: '1625 H Street NW, Washington, DC', point: [-77.037,38.9] },
      { id: 'candidate-2', label: 'H Street NE, Washington, DC', point: [-77.003,38.9] }
    ] });
  });
  await page.goto('/');
  await expect(page.getByLabel('Search country')).toHaveValue('in');
  await expect(page.getByRole('region',{name:'Journey map'}).getByText('India',{exact:true})).toBeVisible();
  await page.getByLabel('Search country').selectOption('us');
  await expect(page.getByRole('region',{name:'Journey map'}).getByText('United States',{exact:true})).toBeVisible();
  const pickup = page.getByRole('combobox', { name: 'Pickup' });
  await pickup.fill('1625 H St Washington');
  await expect(page.getByRole('listbox', { name: 'Pickup suggestions' }).getByRole('option')).toHaveCount(2);
  await pickup.press('ArrowDown');
  await pickup.press('Enter');
  await expect(pickup).toHaveValue('1625 H Street NW, Washington, DC');
  await expect(page.getByText('Location set · Lat 38.900000 · Lng -77.037000')).toBeVisible();
});
});

test('a private ride draft persists after reload and can be removed', async ({ page }) => {
  await signIn(page, 'Mira');
  await page.goto('/offer/new');
  await page.getByLabel('Search country').selectOption('in');
  for (const [label, lat, lon] of [['Pickup','18.533','73.852'],['Destination','18.557','73.808']]) {
    await page.getByLabel(label, { exact: true }).fill(label === 'Pickup' ? 'North entrance' : 'Aundh gate');
    await page.locator('.address-field').filter({has:page.getByRole('combobox',{name:label,exact:true})}).getByText('Enter coordinates',{exact:true}).click();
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

test('the terms page is public and linked from the footer', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name:'Terms of Service', exact:true }).click();
  await expect(page).toHaveURL(/\/terms$/);
  await page.route('**/api/v1/bootstrap', route => route.abort());
  await page.reload();
  await expect(page.getByRole('heading', { name:'Terms of Service', exact:true })).toBeVisible();
  await expect(page.getByRole('main').getByRole('link', { name:'Privacy page' })).toHaveAttribute('href','/privacy');
  await page.getByRole('main').getByRole('link', { name:'Privacy page' }).click();
  await expect(page.getByRole('heading', { name:'Privacy Policy', exact:true })).toBeVisible();
  await expect(page.getByRole('heading', { name:'Protecting your data' })).toBeVisible();
});

test('the API rejects writes from another origin and preserves API 404s', async ({ request }) => {
  const rejected = await request.post('/api/v1/auth/local', { data: { profile: 'driver' }, headers: { Origin: 'https://unrelated.example' } });
  expect(rejected.status()).toBe(403);
  const unaccepted = await request.post('/api/v1/auth/local', { data: { profile: 'driver' }, headers: { Origin: 'http://127.0.0.1:4320' } });
  expect(unaccepted.status()).toBe(400);
  const missing = await request.get('/api/v1/unknown');
  expect(missing.status()).toBe(404);
  expect(missing.headers()['content-type']).toContain('application/json');
  const origin = 'http://127.0.0.1:4320';
  const geocoder = await request.post('/api/v1/road/places', { data: { text: 'Kasba' }, headers: { Origin: origin } });
  expect(geocoder.status()).toBe(503);
  const foreignGeocoder = await request.post('/api/v1/road/places', { data: { text: 'Kasba' }, headers: { Origin: 'https://unrelated.example' } });
  expect(foreignGeocoder.status()).toBe(403);
  const route = await request.post('/api/v1/road/preview', { data: { origin: [73.82,18.54], destination: [73.85,18.57] }, headers: { Origin: origin } });
  expect(route.status()).toBe(503);
  const foreignRoute = await request.post('/api/v1/road/preview', { data: { origin: [73.82,18.54], destination: [73.85,18.57] }, headers: { Origin: 'https://unrelated.example' } });
  expect(foreignRoute.status()).toBe(403);
});
