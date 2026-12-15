// Detects ticket references such as "DF-10" in display text. The stored text is never changed.
import type { Project, Ticket } from '../services/types.ts';

export type ResolvedReference = { ticket: Pick<Ticket, 'id' | 'project_id' | 'title' | 'status'>; key: string };
export type Segment = { text: string } | { text: string; reference: ResolvedReference };
export type Resolver = (key: string, id: number) => ResolvedReference | undefined;

// Inline regions that must stay untouched come first so they win over a reference inside them:
// inline code, link reference definitions, Markdown links and images, autolinks and bare URLs.
// A bare "[label]" only counts as a shortcut reference link when that label has a definition.
const PATTERN = new RegExp([
  '((?:^|\\n)[ ]{0,3}\\[[^\\]\\n]+\\]:[^\\n]*|```[\\s\\S]*?(?:```|$)|`+[^`\\n]*`+|!?\\[(?:[^\\[\\]\\n]|\\[[^\\[\\]\\n]*\\])*\\](?:\\([^)\\n]*\\)|\\[[^\\]\\n]*\\])|!?\\[[^\\]\\n]+\\]|<[A-Za-z][A-Za-z0-9+.-]*:[^>\\s]*>|(?:https?:\\/\\/|www\\.)\\S+)',
  '(?<![A-Za-z0-9_\\-/.#@])([A-Za-z]{2,5})-([1-9]\\d{0,14})(?![A-Za-z0-9_]|-\\d|\\.\\d)'
].join('|'), 'g');

// Optional blockquote markers, indentation and list markers that may precede a fence.
const CONTAINER = '(?:[ \\t]*>)*[ \\t]*(?:(?:[-*+]|\\d+[.)])[ \\t]+)*';

const normalizeLabel = (label: string) => label.trim().replace(/\s+/g, ' ').toLowerCase();

/** Splits text into code blocks (fenced or indented, kept verbatim) and the prose between them. */
function splitCodeBlocks(text: string): { text: string; code: boolean }[] {
  const parts: { text: string; code: boolean }[] = [];
  const lines = text.split('\n');
  let fence: { char: string; length: number } | undefined;
  let previousBlank = true;
  let inIndented = false;
  lines.forEach((line, index) => {
    const withBreak = index < lines.length - 1 ? line + '\n' : line;
    const blank = line.trim() === '';
    let code = false;
    if (fence) {
      code = true;
      const close = new RegExp('^' + CONTAINER + '(`{3,}|~{3,})[ \\t]*$').exec(line);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) fence = undefined;
    } else {
      const open = new RegExp('^' + CONTAINER + '(`{3,}|~{3,})(.*)$').exec(line);
      if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
        fence = { char: open[1][0], length: open[1].length };
        code = true;
        inIndented = false;
      } else if (!blank && /^(?: {4}|\t)/.test(line) && (previousBlank || inIndented)) {
        code = true;
        inIndented = true;
      } else if (blank && inIndented) {
        code = true; // blank line inside an indented code block
      } else {
        inIndented = false;
      }
    }
    previousBlank = blank;
    const last = parts[parts.length - 1];
    if (last && last.code === code) last.text += withBreak;
    else parts.push({ text: withBreak, code });
  });
  return parts;
}

/** Splits text into plain parts and resolved ticket references. Unresolvable references stay plain text. */
export function splitReferences(text: string, resolve: Resolver): Segment[] {
  const segments: Segment[] = [];
  let plain = '';
  const flush = () => { if (plain) segments.push({ text: plain }); plain = ''; };
  const blocks = splitCodeBlocks(text);
  const labels = new Set<string>();
  for (const block of blocks) {
    if (block.code) continue;
    for (const m of block.text.matchAll(/(?:^|\n)[ ]{0,3}\[([^\]\n]+)\]:/g)) labels.add(normalizeLabel(m[1]));
  }
  for (const block of blocks) {
    if (block.code) { plain += block.text; continue; }
    const source = block.text;
    const pattern = new RegExp(PATTERN.source, 'g');
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(source))) {
      if (match[1] !== undefined) {
        const shortcut = /^!?\[([^\]\n]+)\]$/.exec(match[1]);
        if (shortcut && !labels.has(normalizeLabel(shortcut[1]))) {
          // Not a reference link: leave the brackets as text and scan their content.
          pattern.lastIndex = match.index + (match[1].startsWith('!') ? 2 : 1);
          continue;
        }
      }
      plain += source.slice(last, match.index);
      last = match.index + match[0].length;
      const resolved = match[1] === undefined ? resolve(match[2].toUpperCase(), Number(match[3])) : undefined;
      if (resolved) { flush(); segments.push({ text: match[0], reference: resolved }); }
      else plain += match[0];
    }
    plain += source.slice(last);
  }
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
