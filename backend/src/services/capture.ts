// Runs the Chromium capture helper in its own process, outside the agent's process tree.
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { command } from '../process.ts';
import { discardCaptureGrant, issueCaptureGrant } from './capture-grants.ts';

export type CaptureRequest = { url: string; body: string; width: number; height: number; fullPage: boolean };

const helper = fileURLToPath(new URL('../../bin/capture.mjs', import.meta.url));

/** Captures the page and lets the helper post it. The upload token is passed on stdin only. */
export async function captureScreenshot(ticketId: number, runId: number, request: CaptureRequest) {
  const grant = issueCaptureGrant(ticketId, runId);
  const endpoint = `http://127.0.0.1:${process.env.PORT || 3000}/api/tickets/${ticketId}/comments`;
  const { PATH, HOME, CHROMIUM_PATH, PLAYWRIGHT_BROWSERS_PATH } = process.env;
  try {
    const result = await command(process.execPath, ['--disable-sigusr1', helper], tmpdir(), 90000,
      JSON.stringify({ ...request, runId, grant, endpoint }), undefined, undefined, { PATH, HOME, CHROMIUM_PATH, PLAYWRIGHT_BROWSERS_PATH });
    if (result.code === 0) return { status: 201, error: '' };
    try {
      const failure = JSON.parse(result.stdout);
      return { status: Number(failure.status), error: String(failure.error) };
    } catch {
      return { status: 500, error: 'The capture helper failed' };
    }
  } finally {
    discardCaptureGrant(grant);
  }
}
