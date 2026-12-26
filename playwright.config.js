/**
 * Playwright E2E Configuration for ZPK Website
 * Tests critical user flows against local netlify dev (default) and production (if TEST_ENV=production)
 */
const { defineConfig, devices } = require('@playwright/test');

const isLocal = process.env.TEST_ENV !== 'production';
const baseURL = isLocal ? 'http://localhost:3000' : 'https://zpkwebsite.netlify.app';

module.exports = defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: [
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
    ['list'],
    ['json', { outputFile: 'playwright-results.json' }]
  ],
  use: {
    baseURL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    // Increase timeouts for auth flows and async operations
    actionTimeout: 15000,
    navigationTimeout: 30000,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
    },
    // Mobile testing
    {
      name: 'mobile-chrome',
      use: { ...devices['Pixel 5'] },
    },
    {
      name: 'mobile-safari',
      use: { ...devices['iPhone 12'] },
    },
  ],
  webServer: isLocal ? {
    command: 'npm start',
    url: 'http://localhost:3000',
    reuseExistingServer: !process.env.CI,
    timeout: 120000,
    env: {
      PORT: '3000',
      BROWSER: 'none',
      // SecurityLayer czyta ID admina zwolnionego z blokady klawiszy WYŁĄCZNIE
      // stąd — w kodzie nie ma już fallbacku. test-helpers wstrzykuje sesję
      // pod dokładnie tym ID, więc bez tej pozycji scenariusz "admin nie
      // dostaje alertu" przestaje przechodzić. (To publiczny snowflake, nie
      // sekret: realna autoryzacja admina po stronie API idzie po rolach
      // Discord, nie po tym ID.)
      REACT_APP_SECURITY_ADMIN_ID: '687701665771814939'
    }
  } : undefined,
  // Global setup/teardown
  globalSetup: require.resolve('./tests/e2e/global-setup.js'),
  globalTeardown: require.resolve('./tests/e2e/global-teardown.js'),
});