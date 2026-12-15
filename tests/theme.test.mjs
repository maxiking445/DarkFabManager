import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { createServer } from 'vite';

function luminance(hex) {
  const [red, green, blue] = hex.match(/\w{2}/g).map(channel => {
    const value = Number.parseInt(channel, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return red * 0.2126 + green * 0.7152 + blue * 0.0722;
}

function assertContrast(foreground, background, minimum, description) {
  const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  const ratio = (values[0] + 0.05) / (values[1] + 0.05);
  assert.ok(ratio >= minimum, `${description} contrast is ${ratio.toFixed(2)}:1`);
}

// Install Chromium with npx playwright install chromium or set CHROMIUM_PATH.
test('theme follows the system until a keyboard choice and survives automatic updates', async t => {
  const server = await createServer({ server: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  await server.listen();
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ colorScheme: 'dark', viewport: { width: 360, height: 800 } });
  page.setDefaultTimeout(5000);
  await page.clock.install();
  await page.route('https://**', route => route.abort());
  await page.addInitScript(() => {
    window.EventSource = class {
      constructor(url) {
        if (url === '/api/events') window.stream = this;
      }
      close() { this.onmessage = null; }
    };
  });
  let name = 'Initial';
  await page.route('**/api/state', route => route.fulfill({ json: {
    projects: [{ id: 1, name }], tickets: [], agents: [], roles: [], jobs: [], runs: [], settings: {}
  }}));
  await page.route('**/api/providers', route => route.fulfill({ json: {} }));
  await page.goto(server.resolvedUrls.local[0]);
  const toggle = page.getByRole('button', { name: /theme, switch to/i });
  async function check(theme) {
    await page.waitForFunction(value => document.documentElement.dataset.theme === value, theme);
    assert.equal(await page.locator('html').evaluate(el => getComputedStyle(el).colorScheme), theme);
    assert.match(await toggle.innerText(), new RegExp(theme, 'i'));
  }
  await check('dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await check('light');
  assert.equal(await page.getByRole('button', { name: /refresh/i }).count(), 0);
  const bounds = await toggle.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 360);
  await page.getByRole('combobox', { name: 'Project' }).press('Tab');
  assert.ok(await toggle.evaluate(el => el === document.activeElement && getComputedStyle(el).outlineStyle === 'solid'));
  await page.keyboard.press('Space');
  await check('dark');
  await page.reload();
  await check('dark');
  await page.getByRole('heading', { name: 'Initial' }).waitFor();
  name = 'Updated';
  await page.clock.fastForward(10001);
  await page.getByRole('heading', { name: 'Updated' }).waitFor();
  await check('dark');
  await toggle.press('Enter');
  await check('light');
  name = 'Live update';
  await page.evaluate(() => window.stream.onmessage(new MessageEvent('message', { data: '{}' })));
  await page.getByRole('heading', { name: 'Live update' }).waitFor();
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.reload();
  await check('light');

  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() { throw new DOMException('Storage unavailable', 'SecurityError'); }
    });
  });
  await page.reload();
  await check('dark');
  await toggle.click();
  await check('light');

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('heading', { name: 'Providers', exact: true }).waitFor();
  for (const theme of ['light', 'dark']) {
    await check(theme);
    const pairs = [
      ['text', 'surface', 4.5], ['secondary', 'card', 4.5], ['muted', 'input', 4.5],
      ['accent', 'highlight', 4.5], ['error', 'error-bg', 4.5],
      ['warning', 'warning-bg', 4.5], ['success', 'success-bg', 4.5],
      ['control', 'input', 3], ['focus', 'bar', 3],
    ];
    const colors = await page.locator('html').evaluate((root, names) => {
      const style = getComputedStyle(root);
      return Object.fromEntries(names.map(name => [name, style.getPropertyValue(`--${name}`).trim()]));
    }, [...new Set(pairs.flatMap(([foreground, background]) => [foreground, background]))]);
    for (const [foreground, background, minimum] of pairs) {
      assertContrast(colors[foreground], colors[background], minimum, `${theme} ${foreground} on ${background}`);
    }
    if (theme === 'light') await toggle.click();
  }
});
