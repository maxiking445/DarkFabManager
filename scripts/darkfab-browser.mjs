#!/usr/bin/env node
import { chromium } from 'playwright-core';

const port = process.env.PORT || '3000';
const [screenshot] = process.argv.slice(2);
if (!/^\d+$/.test(port) || process.argv.length > 3) {
  throw new Error('Usage: PORT=3000 darkfab-browser [screenshot.png]');
}

const origin = new URL(`http://127.0.0.1:${port}`).origin;
// Docker's default namespace restrictions prevent Chromium's Linux sandbox.
const browser = await chromium.launch({
  chromiumSandbox: false,
});
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    serviceWorkers: 'block',
  });
  await page.route('**/*', route =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const response = await page.goto(origin, { waitUntil: 'domcontentloaded' });
  if (!response?.ok()) throw new Error(`Failed to load ${origin}: ${response?.status()}`);
  await page.locator('body > :visible').first().waitFor({ timeout: 10000 });
  if (screenshot) await page.screenshot({ path: screenshot, type: 'png', fullPage: true });
  else console.log(await page.content());
} finally {
  await browser.close();
}
