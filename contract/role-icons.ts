/** Canonical Font Awesome Free Solid icon names (no prefix) offered for roles. */
export const roleIconNames = [
  'code', 'vial', 'magnifying-glass', 'palette', 'shield', 'bug', 'gears', 'book', 'pen', 'rocket',
  'list-check', 'comments', 'lightbulb', 'wrench', 'chart-line', 'lock', 'flask', 'sitemap',
  'clipboard-check', 'user-tie',
] as const;

export type RoleIconName = (typeof roleIconNames)[number];

/** Shown for stored values that are not a known icon name (e.g. legacy characters). */
export const fallbackRoleIcon = 'circle-question';

export const isRoleIconName = (value: unknown): value is RoleIconName =>
  typeof value === 'string' && (roleIconNames as readonly string[]).includes(value);
