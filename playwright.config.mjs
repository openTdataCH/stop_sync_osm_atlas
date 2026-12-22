import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.BASE_URL || 'http://localhost:5001';
const isTrace = process.env.E2E_TRACE === '1';
const isLiveCanary = process.env.LIVE_CANARY === '1';

const projects = [
  {
    name: 'chromium-desktop',
    use: {
      ...devices['Desktop Chrome'],
      viewport: { width: 1280, height: 800 },
    },
  },
  ...(!isTrace
    ? [
        {
          name: 'chromium-mobile',
          use: {
            ...devices['Pixel 7'],
            viewport: { width: 390, height: 844 },
          },
          testMatch: /01-smoke-and-layout|04-quality-data-operators-docs/,
        },
        {
          name: 'webkit-mobile',
          use: {
            ...devices['iPhone 14'],
            viewport: { width: 390, height: 844 },
          },
          testMatch: /01-smoke-and-layout|04-quality-data-operators-docs/,
        },
      ]
    : []),
];

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: isLiveCanary ? [/live-canary\.canary\.mjs/] : [/\.spec\.mjs$/],
  fullyParallel: !isTrace,
  forbidOnly: Boolean(process.env.CI),
  retries: isTrace ? 0 : (process.env.CI ? 1 : 0),
  workers: isTrace ? 1 : (process.env.CI ? 2 : 4),
  timeout: 45_000,
  expect: {
    timeout: 10_000,
  },
  // In CI the JUnit file goes to the quality report, which counts each test file's results for its module.
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never' }], ['junit', { outputFile: process.env.PLAYWRIGHT_JUNIT_OUTPUT || 'test-results/e2e-tests.xml' }]]
    : 'list',
  use: {
    baseURL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    actionTimeout: 10_000,
    navigationTimeout: 15_000,
  },
  projects,
});
