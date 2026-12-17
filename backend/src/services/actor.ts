// Who is using the app. DarkFab is a local, single-user application without sign-in, so the server
// always derives the same identity. It never comes from the request or the editable profile name.
export type Actor = {
  userId: number;
  /** The only MCP tools this identity may call through chat. */
  tools: readonly string[];
};

const CHAT_TOOLS = ['list_projects', 'list_tickets', 'get_ticket', 'create_ticket', 'update_ticket'] as const;

export const signedInUser = (): Actor => ({ userId: 1, tools: CHAT_TOOLS });
