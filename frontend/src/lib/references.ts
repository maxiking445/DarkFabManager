// Detects ticket references such as "DF-10" in display text. The stored text is never changed.
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import type { Project, Ticket } from '../services/types.ts';

export type ResolvedReference = { ticket: Pick<Ticket, 'id' | 'project_id' | 'title' | 'status'>; key: string };
export type Segment = { text: string } | { text: string; reference: ResolvedReference };
export type Resolver = (key: string, id: number) => ResolvedReference | undefined;

// A KEY-N token that is not part of a longer word, path, address or version number.
const TOKEN = /(?<![A-Za-z0-9_\-/.#@])([A-Za-z]{2,5})-([1-9]\d{0,14})(?![A-Za-z0-9_\-]|\.\d)/g;

// Markdown constructs whose source must stay untouched. GFM turns bare URLs into links.
const PROTECTED = new Set(['code', 'inlineCode', 'link', 'linkReference', 'image', 'imageReference', 'definition', 'html']);

// URLs of any scheme, and addresses written without one: known schemes without "//", `www.`,
// hosts followed by a path, query or fragment, and relative paths.
const URL_LIKE = new RegExp([
  /(?<![a-z0-9+.-])[a-z0-9+.-]+:\/\/\S*/,
  /(?<![a-z0-9])(?:https?|ftp|wss?|mailto|tel|sms|urn|data|file|magnet|news|xmpp|geo|sips?):\S+/,
  /www\.\S+/,
  /(?<![a-z0-9.-])(?:(?:[a-z0-9-]+\.)+[a-z]{2,}|localhost|(?:\d{1,3}\.){3}\d{1,3})(?::\d+)?[/?#]\S*/,
  /(?<![^\s(<["'])(?:\.{0,2}\/|[?#])\S*/
].map(pattern => pattern.source).join('|'), 'gi');

// Treated as links even when CommonMark does not: reference-style links without a definition
// and inline links with an invalid destination.
const LINK_LIKE = /!?\[[^\]\n]*\](?:\[[^\]\n]*\]|\([^)\n]*\))/g;

export type Range = [start: number, end: number];
type Node = { type: string; position?: { start: { offset?: number }; end: { offset?: number } }; children?: Node[] };

const parser = unified().use(remarkParse).use(remarkGfm);

/** Ranges of URLs and link syntax that appear as ordinary text. */
export function linkRanges(text: string): Range[] {
  return [URL_LIKE, LINK_LIKE].flatMap(pattern =>
    [...text.matchAll(pattern)].map((match): Range => [match.index, match.index + match[0].length]));
}

/** Source ranges of code and links, found with the same Markdown grammar that renders descriptions. */
function protectedRanges(text: string): Range[] {
  const ranges: Range[] = [];
  const walk = (node: Node) => {
    if (PROTECTED.has(node.type)) ranges.push([node.position!.start.offset!, node.position!.end.offset!]);
    else node.children?.forEach(walk);
  };
  walk(parser.parse(text) as Node);
  return ranges.concat(linkRanges(text));
}

/** Splits text that contains no markup to protect. Unresolvable references stay plain text. */
export function splitTokens(text: string, resolve: Resolver, ranges: Range[] = []): Segment[] {
  const segments: Segment[] = [];
  let done = 0;
  for (const match of text.matchAll(TOKEN)) {
    if (ranges.some(([start, end]) => match.index >= start && match.index < end)) continue;
    const reference = resolve(match[1].toUpperCase(), Number(match[2]));
    if (!reference) continue;
    if (match.index > done) segments.push({ text: text.slice(done, match.index) });
    segments.push({ text: match[0], reference });
    done = match.index + match[0].length;
  }
  if (done < text.length) segments.push({ text: text.slice(done) });
  return segments;
}

/** Splits Markdown-like source text, leaving code blocks, inline code, links and URLs as plain text. */
export function splitReferences(text: string, resolve: Resolver): Segment[] {
  return splitTokens(text, resolve, protectedRanges(text));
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
