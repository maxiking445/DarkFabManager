import { useEffect, useState } from 'react';
import { api } from '../services/client.ts';
import type { AgentDraft, JobDraft, LoginStatus } from '../services/types.ts';

/** A provider login in progress: the session id is known as soon as it starts. */
export type LoginSession = Partial<LoginStatus> & { id: string; status: LoginStatus['status']; output: string };

/**
 * Drafts and the login session of the settings view. They live above the view so they
 * survive navigating away and back, and a running login keeps being polled.
 */
export function useSettingsSession(onError: (message: string) => void) {
  const [agentDraft, setAgentDraft] = useState<AgentDraft | null>(null);
  const [jobDraft, setJobDraft] = useState<JobDraft | null>(null);
  const [login, setLogin] = useState<LoginSession | null>(null);

  useEffect(() => {
    if (!login?.id || login.status !== 'running') return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const status = await api.loginStatus(login.id);
        if (active) setLogin({ ...status, id: login.id });
      } catch (e) {
        if (!active) return;
        if (e instanceof Error && e.message === 'Login session not found') {
          setLogin({ id: login.id, provider: login.provider, status: 'failed', output: 'Login session expired. Please retry.' });
          return;
        }
        onError(String(e));
      }
      if (active) timer = setTimeout(poll, 1500);
    };
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [login?.id, login?.status]);

  return { agentDraft, setAgentDraft, jobDraft, setJobDraft, login, setLogin };
}

export type SettingsSession = ReturnType<typeof useSettingsSession>;
