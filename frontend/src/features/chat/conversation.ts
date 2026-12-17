// The chat of one user and project, kept in this tab's sessionStorage.
import type { ChatProposal } from '../../services/types.ts';

export type ChatEntry = {
  role: 'user' | 'assistant';
  content: string;
  proposal?: ChatProposal & { state: 'pending' | 'saved' | 'discarded' };
  /** The ticket a confirmed preview produced. */
  saved?: { ticket_id: number; project_id: number };
};
export type Conversation = { entries: ChatEntry[]; draft: string };

export const emptyConversation: Conversation = { entries: [], draft: '' };

/** The single local user (the server's identity). The profile name is editable, so it never keys anything. */
export const LOCAL_USER = 1;

export const conversationKey = (userId: number, projectId: number) => `darkfab.chat:${userId}:${projectId}`;

export function loadConversation(key: string, storage: Pick<Storage, 'getItem'> = sessionStorage): Conversation {
  try {
    const value = JSON.parse(storage.getItem(key) ?? 'null');
    if (Array.isArray(value?.entries) && typeof value.draft === 'string') return value;
  } catch { /* Unreadable storage starts a new conversation. */ }
  return emptyConversation;
}

/** The newest messages in the shape and limits of `ChatRequest`. */
export function requestMessages(entries: ChatEntry[], text: string) {
  return [...entries, { role: 'user' as const, content: text }].slice(-40).map(({ role, content, ...entry }) => {
    const preview = (entry as ChatEntry).proposal;
    const note = preview ? `\n[Preview ${preview.state}: ${JSON.stringify({ tool: preview.tool, ticket_id: preview.ticket_id, ...preview.fields })}]` : '';
    return { role, content: (content + note).slice(0, 8000) };
  });
}
