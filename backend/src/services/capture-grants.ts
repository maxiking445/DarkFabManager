// Short-lived bearer tokens of one run. They live in memory only, so a restart invalidates all of them.
// - 'request' tokens go to the agent. They can only ask for a capture of a web page.
// - 'upload' tokens can post image bytes. Only the manager's capture helper ever receives one.
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

type Kind = 'request' | 'upload';
export type CaptureGrant = { kind: Kind; ticketId: number; runId: number; revoked: boolean; expiresAt: number };

const LIFETIME = 2 * 60 * 60 * 1000;
const grants = new Map<string, CaptureGrant>();
const digest = (token: string) => createHash('sha256').update(token).digest('hex');

/** The command an agent runs. It sends a capture request and has no access to image uploads. */
export const screenshotCommand = fileURLToPath(new URL('../../bin/screenshot.mjs', import.meta.url));

export function issueCaptureGrant(ticketId: number, runId: number, kind: Kind = 'upload') {
  for (const [key, grant] of grants) if (grant.expiresAt <= Date.now()) grants.delete(key);
  const token = randomBytes(32).toString('base64url');
  grants.set(digest(token), { kind, ticketId, runId, revoked: false, expiresAt: Date.now() + LIFETIME });
  return token;
}

/** Forgets a token that has served its purpose. */
export function discardCaptureGrant(token: string) {
  grants.delete(digest(token));
}

/** Revoked grants are remembered until they expire, so a late upload is told that its run is over. */
export function revokeCaptureGrants(runId: number) {
  for (const grant of grants.values()) if (grant.runId === runId) grant.revoked = true;
}

export function captureGrant(authorization: string | undefined, kind: Kind) {
  const token = /^Bearer ([\w-]{1,200})$/.exec(authorization || '')?.[1];
  const grant = token ? grants.get(digest(token)) : undefined;
  return grant && grant.kind === kind && grant.expiresAt > Date.now() ? grant : undefined;
}

/**
 * Environment and prompt text for an agent run. The variable names avoid TOKEN/KEY/SECRET because
 * agent CLIs may strip such variables from their shells, and this one is meant to be used there.
 */
export function captureAccess(ticketId: number, runId: number) {
  return {
    env: {
      ...process.env,
      DARKFAB_SCREENSHOT: screenshotCommand,
      DARKFAB_CAPTURE_REQUEST: issueCaptureGrant(ticketId, runId, 'request'),
      DARKFAB_CAPTURE_URL: `http://127.0.0.1:${process.env.PORT || 3000}/api/tickets/${ticketId}/screenshots`
    },
    prompt: '\n\nSCREENSHOT EVIDENCE: To show a UI result on this ticket, run `node "$DARKFAB_SCREENSHOT" <http(s) URL> "<comment text>"` (options: --width, --height, --full-page). It captures the page with headless Chromium and posts it as a ticket comment. Capture only pages that are relevant to this ticket and show no credentials.'
  };
}
