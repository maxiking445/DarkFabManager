import { api } from '../../services/client.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import type { Onboarding } from '../../services/types.ts';

/** Saves setup progress on the server; the change shows at once. */
export function useSaveOnboarding() {
  const { setState, refresh, setError } = useWorkspace();
  return async (patch: Partial<Onboarding>) => {
    setState(state => ({ ...state, onboarding: { ...state.onboarding, ...patch } }));
    try {
      await api.saveOnboarding(patch);
      await refresh();
    } catch (error) {
      setError(String(error));
    }
  };
}
