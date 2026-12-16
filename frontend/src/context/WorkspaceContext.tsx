import { createContext, useContext, type Dispatch, type SetStateAction } from 'react';
import type { Project, Providers, State } from '../services/types.ts';
import type { View } from '../lib/navigation.ts';

export type Act = (fn: () => Promise<unknown>, message?: string, onError?: (message: string) => void) => Promise<void>;

/** What nearly every view needs: the shared state and the common ways to change it. */
export type Workspace = {
  state: State;
  setState: Dispatch<SetStateAction<State>>;
  refresh: () => Promise<void>;
  /** Project the workspace is showing (0 when there is none). */
  projectId: number;
  project: Project | undefined;
  providers: Providers;
  setProviders: Dispatch<SetStateAction<Providers>>;
  /** Runs an API call, then reports success or the failure and refreshes the state. */
  act: Act;
  setError: (message: string) => void;
  /** Navigates to a view (sets the URL hash). */
  goTo: (view: View, id?: number | string, project?: number) => void;
};

const WorkspaceContext = createContext<Workspace | null>(null);

export const WorkspaceProvider = WorkspaceContext.Provider;

export function useWorkspace(): Workspace {
  const workspace = useContext(WorkspaceContext);
  if (!workspace) throw Error('useWorkspace must be used inside <WorkspaceProvider>');
  return workspace;
}

/** For presentational components that can also render without a workspace. */
export function useOptionalWorkspace(): Workspace | null {
  return useContext(WorkspaceContext);
}
