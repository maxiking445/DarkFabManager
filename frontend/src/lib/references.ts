// Detects ticket references such as "DF-10" in display text. The stored text is never changed.
import type { Project, Ticket } from '../services/types.ts';

export type ResolvedReference = { ticket: Pick<Ticket, 'id' | 'project_id' | 'title' | 'status'>; key: string };
export type Segment = { text: string } | { text: string; reference: ResolvedReference };
export type Resolver = (key: string, id: number) => ResolvedReference | undefined;

// Regions that must stay untouched come first so they win over a reference inside them:
// fenced code, inline code, Markdown links and images, autolinks and bare URLs.
const PATTERN = new RegExp([
  '((?:^|\\n)[ ]{0,3}```[\\s\\S]*?(?:\\n[ ]{0,3}```[^\\n]*(?=\\n|$)|$)|(?:^|\\n)[ ]{0,3}~~~[\\s\\S]*?(?:\\n[ ]{0,3}~~~[^\\n]*(?=\\n|$)|$)|```[\\s\\S]*?(?:```|$)|`[^`\\n]*`|(?:^|\\n)[ ]{0,3}\\[[^\\]\\n]+\\]:[^\\n]*|!?\\[[^\\]\\n]*\\](?:\\([^)\\n]*\\)|\\[[^\\]\\n]*\\])|<[A-Za-z][A-Za-z0-9+.-]*:[^>\\s]*>|(?:https?:\\/\\/|www\\.)\\S+)',
  '(?<![A-Za-z0-9_\\-/.#@])([A-Za-z]{2,5})-([1-9]\\d{0,14})(?![A-Za-z0-9_]|-\\d|\\.\\d)'
].join('|'), 'g');

/** Splits text into plain parts and resolved ticket references. Unresolvable references stay plain text. */
export function splitReferences(text: string, resolve: Resolver): Segment[] {
  const segments: Segment[] = [];
  let plain = '';
  let last = 0;
  const flush = () => { if (plain) segments.push({ text: plain }); plain = ''; };
  for (const match of text.matchAll(PATTERN)) {
    plain += text.slice(last, match.index);
    last = match.index + match[0].length;
    const resolved = match[1] === undefined ? resolve(match[2].toUpperCase(), Number(match[3])) : undefined;
    if (resolved) { flush(); segments.push({ text: match[0], reference: resolved }); }
    else plain += match[0];
  }
  plain += text.slice(last);
  flush();
  return segments;
}

/** Resolves KEY-N: N is the global ticket id and KEY must be the key (or a reserved former key) of its project. */
export function createResolver(projects: Project[], tickets: Ticket[]): Resolver {
  const owner = new Map<string, number>();
  for (const project of projects) {
    for (const key of project.key_aliases || []) owner.set(key.toUpperCase(), project.id);
    if (project.key) owner.set(project.key.toUpperCase(), project.id);
  }
  const byId = new Map(tickets.map(ticket => [ticket.id, ticket]));
  const keyOf = new Map(projects.map(project => [project.id, project.key]));
  return (key, id) => {
    const ticket = byId.get(id);
    if (!ticket || owner.get(key) !== ticket.project_id) return undefined;
    return { ticket, key: keyOf.get(ticket.project_id) || key };
  };
}
