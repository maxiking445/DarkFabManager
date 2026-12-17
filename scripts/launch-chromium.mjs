import { spawnSync } from 'node:child_process';

// Probe user namespaces only: a denied PID or network namespace says nothing about them.
export function userNamespacesUnavailable(spawn = spawnSync) {
  const probe = spawn('unshare', ['--user', '--map-root-user', 'true'], { stdio: 'ignore' });
  // A probe that could not run proves nothing, so the sandbox stays required.
  return typeof probe.status === 'number' && probe.status !== 0;
}

// Always try the sandbox first. --no-sandbox is only for non-root processes without user namespaces.
export async function launchChromium(chromium, { unavailable = userNamespacesUnavailable, uid = process.getuid?.() } = {}) {
  try {
    return await chromium.launch({ chromiumSandbox: true });
  } catch (error) {
    if (uid === 0 || !unavailable()) throw error;
    console.error('User namespaces are unavailable; starting Chromium with --no-sandbox.');
    return chromium.launch({ chromiumSandbox: false });
  }
}
