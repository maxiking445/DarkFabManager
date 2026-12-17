#!/usr/bin/env node
// Agent command: asks the manager to screenshot a web page and attach it to the run's ticket.
// Usage: node screenshot.mjs <http(s) URL> "<comment text>" [--width=1280] [--height=800] [--full-page]
import { parseArgs } from 'node:util';

function fail(message) {
  console.error(`Screenshot failed: ${message}`);
  process.exit(1);
}

const { DARKFAB_CAPTURE_REQUEST: token, DARKFAB_CAPTURE_URL: endpoint } = process.env;
if (!token || !endpoint) fail('this command only works inside a DarkFab ticket run');

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: { width: { type: 'string', default: '1280' }, height: { type: 'string', default: '800' }, 'full-page': { type: 'boolean', default: false } }
  });
} catch (error) { fail(error.message); }
const [url, body] = args.positionals;
if (!url || !body?.trim()) fail('usage: screenshot.mjs <http(s) URL> "<comment text>" [--width=N] [--height=N] [--full-page]');

try {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ url, body, width: Number(args.values.width), height: Number(args.values.height), fullPage: args.values['full-page'] }),
    signal: AbortSignal.timeout(100000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) fail(`HTTP ${response.status}: ${result.error || response.statusText}`);
  console.log('Screenshot attached to the ticket.');
} catch (error) { fail(error.message); }
