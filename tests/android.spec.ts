import { expect, test } from '@playwright/test';

test('serves the signed Android package association directly as JSON', async ({ request }) => {
  const response = await request.get('/.well-known/assetlinks.json', { maxRedirects: 0 });
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toMatch(/^application\/json\b/);
  expect(await response.json()).toEqual([
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: 'com.safarsathi.app',
        sha256_cert_fingerprints: [expect.stringMatching(/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/)],
      },
    },
  ]);
});
