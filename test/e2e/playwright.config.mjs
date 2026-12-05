// The browser checks (npm run test:e2e): Sherlog's pages drawn by the harness in Chromium, once in light and once in
// dark (the system preference, which the harness turns into Atlassian's colour mode). Reports in reports/e2e/.
import { defineConfig, devices } from 'playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.mjs',
  outputDir: '../../reports/e2e/results',
  forbidOnly: !!process.env.CI,
  timeout: 60_000, // a page is checked by axe twice over and audited at two widths: slower on a small CI runner
  reporter: [['list'], ['html', { outputFolder: '../../reports/e2e/html', open: 'never' }]],
  use: { ...devices['Desktop Chrome'], trace: 'retain-on-failure' },
  projects: [
    { name: 'light', use: { colorScheme: 'light' } },
    { name: 'dark', use: { colorScheme: 'dark' } },
  ],
});
