/** Roles that can be assigned to tickets and have a model setting. */
export const ROLES = ['clarify', 'implement', 'test', 'review', 'ux'];

/** Roles with a configurable provider and model. */
export const MODEL_ROLES = ROLES.slice(0, 3);

export const ROLE_LABELS: Record<string, string> = {
  clarify: 'Clarify', implement: 'Implement', test: 'Tester', review: 'Code review', ux: 'UX designer'
};

export const AVATAR_CHOICES = ['fox', 'owl', 'wolf', 'cat', 'bear', 'rabbit', 'otter', 'raven'];

const AVATAR_GLYPHS: Record<string, string> = {
  fox: '🦊', owl: '🦉', wolf: '🐺', cat: '🐱', bear: '🐻', rabbit: '🐰', otter: '🦦', raven: '🐦‍⬛'
};

export function avatarGlyph(name: string | undefined, fallback = '🐾') {
  return (name && AVATAR_GLYPHS[name]) || fallback;
}

export const PROVIDERS = ['codex', 'claude', 'ollama'];

/** Ticket flags the user can clear with "Retry / resume". */
export const RESUMABLE_FLAGS = [
  'interrupted', 'cancelled', 'blocked', 'auth', 'quota', 'environment', 'model',
  'approval_needed', 'capability', 'checks_failed', 'merge_wait', 'stale'
];

/** Flags that need a human decision (shown on "Needs attention"). Dependency and pending-check waits do not. */
export const AUTOMATIC_FLAGS = ['dependency', 'checks_pending'];

export const BOARD_COLUMNS: [status: string, title: string][] = [
  ['draft', 'Draft'], ['ready_check', 'Ready Check'], ['todo', 'Todo'],
  ['progress', 'Progress'], ['test', 'Test'], ['done', 'Done']
];
