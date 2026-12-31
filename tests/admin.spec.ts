import { expect, test } from '@playwright/test';

test('community owners can page through members, review private proof and approve a request', async ({ page }, testInfo) => {
  const fixture = await (await page.request.get('/api/v1/bootstrap')).json();
  const group = { id: '60000000-0000-4000-8000-000000000001', name: 'North Campus Carpool', description: 'Carpooling for North Campus staff and students.', category: 'Campus', role: 'owner', status: 'approved' };
  const actor = { id: '60000000-0000-4000-8000-000000000002', name: 'Fixture community owner', assurance: 'aal2' };
  const request = { id: '60000000-0000-4000-8000-000000000003', name: 'Fixture applicant', role: 'member', status: 'pending', proof: true };
  let approved = false;
  let proofReads = 0;
  let invitationReads = 0;
  await page.route('**/api/v1/bootstrap', route => route.fulfill({ json: { ...fixture, mode: 'pilot', actor, communities: [group], managed: { open: true, canReview: false, canOperate: false } } }));
  await page.route('**/api/v1/me/notifications', route => route.fulfill({ json: [] }));
  await page.route(`**/api/v1/communities/${group.id}/members`, route => route.fulfill({ json: [
    { ...request, status: approved ? 'approved' : 'pending' },
    { id: actor.id, name: actor.name, role: 'owner', status: 'approved' },
    ...Array.from({ length: 26 }, (_, index) => ({ id: `fixture-${index}`, name: `Fixture member ${index + 1}`, role: 'member', status: 'approved' })),
  ] }));
  await page.route(`**/api/v1/communities/${group.id}/invites`, route => { invitationReads++; return route.fulfill({ json: [] }); });
  await page.route(`**/api/v1/communities/${group.id}/proofs/${request.id}`, route => {
    proofReads++;
    return route.fulfill({ json: { code: 'CAMPUS-FIXTURE', image: '' } });
  });
  await page.route('**/api/v1/commands/community/approve', route => {
    expect(route.request().postDataJSON()).toEqual({ id: group.id, member: request.id });
    approved = true;
    return route.fulfill({ json: { id: request.id } });
  });
  await page.goto(`/communities/${group.id}/admin?section=unknown`);
  const nav = page.getByRole('navigation', { name: 'Community administration' });
  await expect(nav.getByRole('link', { name: 'Members' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: group.name })).toBeVisible();
  await expect(page.getByText('Fixture applicant')).toBeVisible();
  expect(invitationReads).toBe(0);
  expect(proofReads).toBe(0);
  await page.getByRole('button', { name: 'Review proof' }).click();
  await expect(page.getByText('CAMPUS-FIXTURE')).toBeVisible();
  await page.getByRole('button', { name: 'Hide proof' }).click();
  await expect(page.getByText('CAMPUS-FIXTURE')).toHaveCount(0);
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(page.getByText('26–27 of 27')).toBeVisible();
  await page.getByRole('searchbox', { name: 'Find a member' }).fill('member 26');
  await expect(page.getByText('Fixture member 26', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('No pending requests.')).toBeVisible();
  await nav.getByRole('link', { name: 'Invitations' }).click();
  await expect(page.getByText('No invitations issued.')).toBeVisible();
  expect(invitationReads).toBe(1);
  await nav.getByRole('link', { name: 'Members' }).click();
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    if (width === 1440 || width === 390) await page.screenshot({ path: testInfo.outputPath(`community-${width}.png`) });
  }
});

test('the platform workspace keeps navigation available and recovers from a directory failure', async ({ page }, testInfo) => {
  const fixture = await (await page.request.get('/api/v1/bootstrap')).json();
  const actor = { id: '60000000-0000-4000-8000-000000000004', name: 'Fixture platform owner', owner: true };
  await page.route('**/api/v1/bootstrap', route => route.fulfill({ json: { ...fixture, mode: 'pilot', actor, managed: { open: true, canReview: true, canOperate: true } } }));
  await page.route('**/api/v1/me/notifications', route => route.fulfill({ json: [] }));
  let reads = 0;
  await page.route('**/api/v1/admin/communities', route => ++reads === 1
    ? route.fulfill({ status: 503, json: { message: 'Directory temporarily unavailable.' } })
    : route.fulfill({ json: [{ id: 'fixture-group', name: 'Fixture community', admin: null, members: 12, pending: 3, requests: 0, revenue: 3000, deduction_bps: null }] }));
  await page.goto('/admin/');
  await expect(page.getByRole('heading', { name: 'Operations overview' })).toBeVisible();
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    if (width === 1440 || width === 390) await page.screenshot({ path: testInfo.outputPath(`platform-${width}.png`) });
  }
  const nav = page.getByRole('navigation', { name: 'Platform administration' });
  await nav.getByRole('link', { name: 'Communities' }).click();
  await expect(page.getByRole('alert')).toHaveText('Directory temporarily unavailable.');
  await page.getByRole('button', { name: 'Retry directory' }).click();
  await expect(page.getByRole('link', { name: /Fixture community/ })).toBeVisible();
  await expect(page.getByText('3 pending')).toBeVisible();
  await page.getByRole('searchbox').fill('absent');
  await expect(page.getByText('No matching communities.')).toBeVisible();
});
