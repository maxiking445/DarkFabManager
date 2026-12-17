#!/usr/bin/env node
// Capture helper for agent runs: screenshots a web page with headless Chromium and posts it to the run's ticket.
// Usage: node screenshot.mjs <http(s) URL> "<comment text>" [--width=1280] [--height=800] [--full-page]
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';

function fail(message) {
  console.error(`Screenshot failed: ${message}`);
  process.exit(1);
}

const { DARKFAB_CAPTURE_GRANT: grant, DARKFAB_CAPTURE_URL: endpoint, DARKFAB_CAPTURE_RUN: runId } = process.env;
if (!grant || !endpoint || !runId) fail('this command only works inside a DarkFab ticket run');

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: { width: { type: 'string', default: '1280' }, height: { type: 'string', default: '800' }, 'full-page': { type: 'boolean', default: false } }
  });
} catch (error) { fail(error.message); }
const [address, text] = args.positionals;
if (!address || !text?.trim()) fail('usage: screenshot.mjs <http(s) URL> "<comment text>" [--width=N] [--height=N] [--full-page]');
// file:, data: and friends would turn a screenshot into a way to publish local files.
if (!URL.canParse(address) || !['http:', 'https:'].includes(new URL(address).protocol)) fail('only http and https URLs can be captured');
const width = Number(args.values.width), height = Number(args.values.height);
if (![width, height].every(n => Number.isInteger(n) && n >= 1 && n <= 4096)) fail('width and height must be between 1 and 4096');

try {
  let image;
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    const page = await browser.newPage({ viewport: { width, height } });
    await page.goto(address, { waitUntil: 'load', timeout: 30000 });
    image = await page.screenshot({ type: 'png', fullPage: args.values['full-page'], timeout: 30000 });
  } finally { await browser.close(); }

  const form = new FormData();
  form.set('body', text.trim());
  form.set('runId', runId);
  form.set('screenshot', new Blob([image], { type: 'image/png' }), 'screenshot.png');
  const response = await fetch(endpoint, { method: 'POST', headers: { authorization: `Bearer ${grant}` }, body: form, signal: AbortSignal.timeout(60000) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) fail(`HTTP ${response.status}: ${result.error || response.statusText}`);
  console.log('Screenshot attached to the ticket.');
} catch (error) { fail(error.message); }
