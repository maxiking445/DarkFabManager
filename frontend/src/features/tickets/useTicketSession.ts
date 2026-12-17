import { useEffect, useRef, useState, type Dispatch, type MouseEvent, type SetStateAction } from 'react';
import { api } from '../../services/client.ts';
import type { InstructionSnapshot, Ticket, TicketDetail, TicketDraft } from '../../services/types.ts';
import type { Act } from '../../context/WorkspaceContext.tsx';
import { isPlainClick, readLocation, type WorkspaceLocation } from '../../hooks/useLocationState.ts';
import { parseRoute, routeHash, sameDestination } from '../../lib/navigation.ts';

type Options = {
  location: WorkspaceLocation;
  setLocation: Dispatch<SetStateAction<WorkspaceLocation>>;
  /** Ticket id from the URL (0 when no ticket is open). */
  selected: number;
  /** The open ticket's entry in the workspace state, if it exists. */
  ticket: Ticket | undefined;
  projectId: number;
  defaultProject: number;
  refresh: () => Promise<void>;
  setError: (message: string) => void;
  setNotice: (message: string) => void;
  /** Called when the user moves to another destination (not within the same ticket or view). */
  onLeave: () => void;
};

/**
 * Everything about the ticket dialog: the ticket being viewed or edited, unsaved work,
 * history entries for opening and closing, and the action runner that reports into the dialog.
 */
export function useTicketSession(options: Options) {
  const { location: { hash, origin }, setLocation, selected, ticket, projectId, defaultProject, refresh, setError, setNotice, onLeave } = options;

  const [detail, setDetail] = useState<TicketDetail | null>(null);
  const [draft, setDraft] = useState<TicketDraft | null>(null);
  const [preview, setPreview] = useState<InstructionSnapshot | null>(null);
  const [comment, setComment] = useState('');
  const [dialogError, setDialogError] = useState('');
  const [dialogNotice, setDialogNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [createdTicketId, setCreatedTicketId] = useState<number | null>(null);
  const [pendingNavigation, setPendingNavigation] = useState<(() => void) | null>(null);
  const original = useRef<TicketDetail | null>(null);
  /** Element to focus when the dialog closes. */
  const trigger = useRef<HTMLElement | null>(null);
  /** Bumped whenever the dialog is reset so late answers of earlier work are ignored. */
  const sessionId = useRef(0);
  const navigating = useRef(false);

  const dirty = !!draft?.id && JSON.stringify(original.current) !== JSON.stringify(draft);
  const hasUnsavedTicket = !!selected && (dirty || !!comment);
  const isNewlyCreated = selected === createdTicketId;
  const requestNavigation = (proceed: () => void) => {
    if (saving) return false;
    if (!hasUnsavedTicket) { proceed(); return true; }
    setPendingNavigation(() => proceed);
    return false;
  };

  const cancelNavigation = () => setPendingNavigation(null);
  const discardNavigation = () => {
    const proceed = pendingNavigation;
    setPendingNavigation(null);
    proceed?.();
  };

  const ticketProject = ticket?.project_id ?? (parseRoute(hash).projectId || projectId);

  function resetTicket() {
    sessionId.current++;
    original.current = null;
    setDraft(null);
    setPreview(null);
    setComment('');
    setDetail(null);
    setDialogError('');
    setDialogNotice('');
    setCreatedTicketId(null);
  }

  // Discard the ticket draft on history navigation once any pending save has finished.
  useEffect(() => {
    const restore = () => {
      const next = readLocation();
      const same = sameDestination(hash, next.hash, defaultProject);
      if (!same && selected && !navigating.current && (saving || hasUnsavedTicket)) {
        if (hasUnsavedTicket && !saving) {
          // A hashchange has already moved the browser. Preserve the destination entry and
          // put the ticket back on top of it. Back then returns to the real destination,
          // without replacing it and destroying the browser's forward history.
          const returningToOrigin = origin === null || sameDestination(origin, next.hash, defaultProject);
          if (returningToOrigin) {
            history.pushState({ ticketOrigin: origin }, '', hash || location.pathname + location.search);
            setPendingNavigation(() => () => {
              navigating.current = true;
              history.back();
            });
          } else {
            // Forward/new-entry navigation must remain available after the user chooses
            // Discard. Return to the ticket first, then continue forward from the dialog.
            setPendingNavigation(() => () => {
              navigating.current = true;
              history.forward();
            });
            history.back();
          }
        } else {
          // While a save is in flight, keep the current ticket entry in place. The normal
          // save completion path will decide when navigation can continue.
          history.replaceState({ ticketOrigin: origin }, '', hash || location.pathname + location.search);
        }
        return;
      }
      navigating.current = false;
      setLocation(next);
      if (same) return;
      trigger.current = null;
      resetTicket();
      onLeave();
    };
    window.addEventListener('hashchange', restore);
    return () => window.removeEventListener('hashchange', restore);
  }, [hash, origin, selected, defaultProject, saving, hasUnsavedTicket]);

  useEffect(() => {
    if (!hasUnsavedTicket && !(selected && saving)) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasUnsavedTicket, selected, saving]);

  // A successful POST confirms the ticket exists before the workspace list catches up.
  useEffect(() => {
    if (!ticket && !isNewlyCreated) { setDetail(null); return; }
    let active = true;
    void api.ticket(selected).then(data => { if (active) setDetail(data); })
      .catch(e => { if (active) { setDetail(null); setDialogError(String(e)); } });
    return () => { active = false; };
  }, [ticket, selected, isNewlyCreated]);

  const act: Act = async (fn, message = 'Saved', onError) => {
    const session = sessionId.current;
    const reportError = selected ? setDialogError : setError;
    const reportNotice = selected ? setDialogNotice : setNotice;
    try {
      reportError('');
      reportNotice('');
      await fn();
      if (session === sessionId.current) reportNotice(message);
      await refresh();
    } catch (error) {
      if (session === sessionId.current) {
        if (onError) onError(error instanceof Error ? error.message : String(error));
        else reportError(String(error));
      }
    }
  };

  function openTicket(id: number, project: number, opener: HTMLElement | null) {
    resetTicket();
    trigger.current = opener;
    history.pushState({ ticketOrigin: hash }, '', routeHash('ticket', project, id));
    setLocation(readLocation());
  }

  /** Click handler for ticket links: opens the dialog instead of navigating, except for new-tab clicks. */
  function showTicket(event: MouseEvent<HTMLAnchorElement>, target: Pick<Ticket, 'id' | 'project_id'>) {
    if (!isPlainClick(event)) return;
    event.preventDefault();
    openTicket(target.id, target.project_id, event.currentTarget);
  }

  function closeTicket() {
    if (navigating.current || saving) return;
    requestNavigation(() => {
      if (origin !== null) {
        navigating.current = true;
        history.back();
      } else {
        history.replaceState(null, '', routeHash('board', projectId));
        resetTicket();
        setLocation(readLocation());
      }
    });
  }

  /** Click handler for links leaving the dialog (work history): confirms unsaved work first. */
  function followRun(event: MouseEvent<HTMLAnchorElement>) {
    if (!isPlainClick(event)) return;
    if (navigating.current || saving) {
      event.preventDefault();
      return;
    }
    if (hasUnsavedTicket) {
      event.preventDefault();
      const href = event.currentTarget.href;
      requestNavigation(() => { navigating.current = true; window.location.assign(href); });
      return;
    }
    navigating.current = true;
  }

  const saveTicket = async () => {
    if (!draft || saving) return;
    setSaving(true);
    const session = sessionId.current;
    try {
      if (draft.id) {
        await act(async () => {
          await api.updateTicket(draft.id, draft);
          if (session === sessionId.current) setDraft(null);
        }, 'Ticket saved');
        return;
      }

      setError('');
      setNotice('');
      setDialogError('');
      const { id } = await api.createTicket(draft);
      if (session === sessionId.current) {
        openTicket(id, draft.project_id, null);
        setCreatedTicketId(id);
        setDialogNotice('Ticket saved');
      }
      void refresh();
    } catch (error) {
      if (session === sessionId.current) setDialogError(String(error));
    } finally {
      setSaving(false);
    }
  };

  return {
    act, detail, draft, setDraft, preview, setPreview, comment, setComment,
    dialogError, setDialogError, dialogNotice, saving, dirty, original, trigger, sessionId,
    ticketProject, isNewlyCreated, pendingNavigation, cancelNavigation, discardNavigation,
    openTicket, showTicket, closeTicket, followRun, saveTicket
  };
}

export type TicketSession = ReturnType<typeof useTicketSession>;
