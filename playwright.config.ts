import { defineConfig } from '@playwright/test'

const port = 8766
export default defineConfig({
  testDir: './e2e',
  timeout: 75_000,
  workers: 1,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    browserName: 'chromium',
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE },
  },
  webServer: {
    command: `npm run build && wrangler dev --ip 127.0.0.1 --port ${port} --var TEST_MODE:1 --var BROWSER_ORIGIN:https://preview.example.test --persist-to .wrangler/e2e`,
    url: `http://127.0.0.1:${port}/`,
    timeout: 60_000,
    env: { WRANGLER_SEND_METRICS: 'false' },
  },
})
