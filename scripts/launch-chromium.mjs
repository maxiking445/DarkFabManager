import { spawnSync } from 'node:child_process';

// Chromium's sandbox needs unprivileged user, PID and network namespaces.
export function namespacesUnavailable() {
  const probe = spawnSync('unshare', ['--user', '--map-root-user', '--pid', '--net', '--fork', 'true'], { stdio: 'ignore' });
  // A probe that could not run proves nothing, so the sandbox stays required.
  return typeof probe.status === 'number' && probe.status !== 0;
}

// Always try the sandbox first. --no-sandbox is only for non-root processes without user namespaces.
export async function launchChromium(chromium, { unavailable = namespacesUnavailable, uid = process.getuid?.() } = {}) {
  try {
    return await chromium.launch({ chromiumSandbox: true });
  } catch (error) {
    if (uid === 0 || !unavailable()) throw error;
    console.error('User namespaces are unavailable; starting Chromium with --no-sandbox.');
    return chromium.launch({ chromiumSandbox: false });
  }
}
