import { defineConfig, devices } from '@playwright/test';

/** Browser e2e for the main UI flows (T-40). Start the stand with e2e/run.sh — it seeds a dedicated database. */
const chrome = process.env.PW_CHROME ? { launchOptions: { executablePath: process.env.PW_CHROME, args: ['--no-sandbox'] } } : {};
export default defineConfig({
  testDir: 'e2e',
  timeout: 45_000,
  retries: process.env.CI ? 1 : 0,
  workers: 1, // one shared demo database; tests are ordered and idempotent per run
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: 'e2e-report' }]] : 'list',
  use: { baseURL: process.env.E2E_BASE ?? 'http://127.0.0.1:8099', trace: 'retain-on-failure', screenshot: 'only-on-failure', locale: 'ru-RU', timezoneId: 'Asia/Almaty', ...chrome },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, ...chrome }, testMatch: /desktop\..*\.spec\.ts/ },
    { name: 'mobile', use: { ...devices['Pixel 7'], ...chrome }, testMatch: /mobile\..*\.spec\.ts/ },
  ],
});
