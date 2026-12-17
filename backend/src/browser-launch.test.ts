import { test } from 'node:test';
import assert from 'node:assert/strict';

const { launchChromium, userNamespacesUnavailable } =await import(new URL('../../scripts/launch-chromium.mjs', import.meta.url).href);

function fake(sandboxWorks: boolean) {
  const launches: boolean[] = [];
  return { launches, launch: async ({ chromiumSandbox }: { chromiumSandbox: boolean }) => {
    launches.push(chromiumSandbox);
    if (chromiumSandbox && !sandboxWorks) throw new Error('launch failed');
    return 'browser';
  } };
}

test('agent browser keeps the sandbox when it starts', async () => {
  const chromium = fake(true);
  await launchChromium(chromium, { unavailable: () => true, uid: 1000 });
  assert.deepEqual(chromium.launches, [true]);
});

test('agent browser drops the sandbox only without user namespaces', async () => {
  const chromium = fake(false);
  await launchChromium(chromium, { unavailable: () => true, uid: 1000 });
  assert.deepEqual(chromium.launches, [true, false]);
});

test('agent browser does not drop the sandbox for other failures or as root', async () => {
  for (const options of [{ unavailable: () => false, uid: 1000 }, { unavailable: () => true, uid: 0 }]) {
    const chromium = fake(false);
    await assert.rejects(launchChromium(chromium, options), /launch failed/);
    assert.deepEqual(chromium.launches, [true]);
  }
});

test('sandbox fallback probes user namespaces only', () => {
  const calls: unknown[] = [];
  const probe = (status: number | null) => (command: string, args: string[]) => {
    calls.push([command, args]);
    return { status };
  };
  assert.equal(userNamespacesUnavailable(probe(1)), true);
  assert.equal(userNamespacesUnavailable(probe(0)), false);
  assert.equal(userNamespacesUnavailable(probe(null)), false);
  assert.deepEqual(calls[0], ['unshare', ['--user', '--map-root-user', 'true']]);
});
