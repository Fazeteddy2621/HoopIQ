import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests run the real API (against a disposable e2e database) and the Vite dev server.
 * Device projects cover the spec's targets: iPad landscape/portrait, iPhone, and desktop browsers.
 */
const E2E_DB = process.env.E2E_DATABASE_URL ?? 'postgres://hoopiq:hoopiq@localhost:5432/hoopiq_e2e';

const E2E_VIDEO_DIR = '/tmp/hoopiq-e2e-videos';
/** Set to test an already running deployment (e.g. the Docker prototype at http://localhost:3001) instead of starting servers. */
const BASE_URL = process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  // E2E_INSECURE_TLS: accept a self-signed/local certificate (testing the HTTPS setup on localhost).
  use: { baseURL: BASE_URL ?? 'http://localhost:5174', trace: 'off', ignoreHTTPSErrors: !!process.env.E2E_INSECURE_TLS },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'ipad-landscape', use: { ...devices['iPad Pro 11 landscape'], browserName: 'chromium' } },
    { name: 'ipad-portrait', use: { ...devices['iPad Pro 11'], browserName: 'chromium' } },
    { name: 'iphone', use: { ...devices['iPhone 15 Pro'], browserName: 'chromium' } },
  ],
  webServer: BASE_URL ? undefined : [
    {
      // Video: embedded worker, throwaway storage, 1 MiB upload parts so even small test files upload in several parts.
      command: `rm -rf ${E2E_VIDEO_DIR} && DATABASE_URL=${E2E_DB} PORT=3101 LOG_LEVEL=warn AUTH_RATE_LIMIT_PER_MIN=1000 `
        + `AI_FEATURES=${process.env.E2E_AI ? 'on' : 'off'} ANTHROPIC_API_KEY= GEMINI_API_KEY= GOOGLE_API_KEY= VIDEO_WORKER=embedded VIDEO_DIR=${E2E_VIDEO_DIR} QUEUE_PREFIX=hoopiq-e2e UPLOAD_PART_BYTES=1048576 npx tsx ../api/src/server.ts`,
      url: 'http://localhost:3101/api/health',
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      // Production build + preview, so the service worker (offline app shell) is exercised for real.
      command: 'npx vite build --logLevel warn && API_URL=http://localhost:3101 npx vite preview --port 5174 --strictPort',
      url: 'http://localhost:5174',
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
