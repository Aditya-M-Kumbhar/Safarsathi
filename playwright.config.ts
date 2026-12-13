import { defineConfig, devices } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export default defineConfig({
  testDir: './tests',
  workers: 1,
  use: { ...devices['Desktop Chrome'], baseURL: 'http://127.0.0.1:4320' },
  webServer: {
    command: 'pnpm start',
    url: 'http://127.0.0.1:4320/api/v1/health',
    env: { PORT: '4320', PUBLIC_APP_URL: 'http://127.0.0.1:4320', LOCAL_DATA_DIR: mkdtempSync(join(tmpdir(), 'safarsathi-e2e-')), DATABASE_URL: '' },
    timeout: 40000,
  },
});
