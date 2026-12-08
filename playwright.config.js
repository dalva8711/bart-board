import { defineConfig, devices } from '@playwright/test';

const PORT = 8181; // separate from the dev server's 8080 so tests never collide with it

export default defineConfig({
  testDir: 'tests/ui',
  outputDir: 'test-results',
  use: { baseURL: `http://127.0.0.1:${PORT}` },
  projects: [
    { name: 'ipad-air-11', use: { ...devices['Desktop Safari'], viewport: { width: 1180, height: 820 } } },
    { name: 'ipad-air-13', use: { ...devices['Desktop Safari'], viewport: { width: 1366, height: 1024 } } },
  ],
  webServer: {
    command: 'node server/index.js --mock',
    url: `http://127.0.0.1:${PORT}/api/health`,
    env: { PORT: String(PORT), HOST: '127.0.0.1' },
    reuseExistingServer: false,
  },
});
