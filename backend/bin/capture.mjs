#!/usr/bin/env node
// Capture helper, started by the manager only: screenshots a web page with headless Chromium and posts it
// to the run's ticket. The request and the upload token arrive on stdin.
import { text } from 'node:stream/consumers';
import { chromium } from 'playwright';

function fail(status, error) {
  process.stdout.write(JSON.stringify({ status, error }));
  process.exit(1);
}

const { url, body, width, height, fullPage, runId, grant, endpoint } = JSON.parse(await text(process.stdin));

let image;
try {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    const page = await browser.newPage({ viewport: { width, height } });
    await page.goto(url, { waitUntil: 'load', timeout: 30000 });
    image = await page.screenshot({ type: 'png', fullPage, timeout: 30000 });
  } finally { await browser.close(); }
} catch (error) { fail(422, `The page could not be captured: ${error.message}`); }

try {
  const form = new FormData();
  form.set('body', body);
  form.set('runId', String(runId));
  form.set('screenshot', new Blob([image], { type: 'image/png' }), 'screenshot.png');
  const response = await fetch(endpoint, { method: 'POST', headers: { authorization: `Bearer ${grant}` }, body: form, signal: AbortSignal.timeout(30000) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) fail(response.status, result.error || response.statusText);
} catch (error) { fail(500, error.message); }
