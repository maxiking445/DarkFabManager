// What rendered Markdown may link to, and how DF-<id> references become links.
import { routeHash } from '../../lib/navigation.ts';

const ATTACHMENT = /^\/api\/attachments\/[0-9a-f-]{36}\.(png|jpg)$/;

/** Images only come from DarkFab attachments. */
export const safeImageUrl = (url: string) => ATTACHMENT.test(url) ? url : '';

/** HTTP(S) and internal links (`#…` or `/…`, but not protocol-relative). Everything else is dropped. */
export const safeLinkUrl = (url: string) =>
  /^https?:\/\//i.test(url) || url.startsWith('#') || /^\/(?![/\\])/.test(url) ? url : '';

export type LinkableTicket = { id: number; project_id: number };

type Node = { type: string; value?: string; url?: string; children?: Node[] };

/** Text inside these nodes is never turned into a ticket link. */
const OPAQUE = new Set(['link', 'linkReference', 'code', 'inlineCode']);

/** Remark plugin: links standalone `DF-<id>` references to tickets that exist. */
export function remarkTicketLinks(tickets: LinkableTicket[]) {
  const byId = new Map(tickets.map(ticket => [ticket.id, ticket]));
  const split = (value: string): Node[] => {
    const nodes: Node[] = [];
    let done = 0;
    for (const match of value.matchAll(/(?<![\w/-])DF-([1-9]\d*)(?![\w-])/g)) {
      const ticket = byId.get(Number(match[1]));
      if (!ticket) continue;
      if (match.index > done) nodes.push({ type: 'text', value: value.slice(done, match.index) });
      nodes.push({ type: 'link', url: routeHash('ticket', ticket.project_id, ticket.id), children: [{ type: 'text', value: match[0] }] });
      done = match.index + match[0].length;
    }
    if (done < value.length) nodes.push({ type: 'text', value: value.slice(done) });
    return nodes;
  };
  const walk = (node: Node) => {
    if (!node.children || OPAQUE.has(node.type)) return;
    node.children = node.children.flatMap(child => {
      if (child.type === 'text') return split(child.value || '');
      walk(child);
      return [child];
    });
  };
  return () => (tree: unknown) => walk(tree as Node);
}

/** Card excerpt: images are shown by their alternative text instead of their URL. */
export const plainPreview = (source: string | undefined) => (source || '').replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').trim();

/** Markdown for an uploaded image. The file name becomes the alternative text. */
export const imageMarkdown = (fileName: string, url: string) =>
  `![${fileName.replace(/\.[^.]*$/, '').replace(/[[\]\\<>`\r\n]/g, ' ').trim() || 'image'}](${url})`;

/** Inserts a block on its own paragraph at `position`, keeping all existing text. */
export function insertBlock(source: string, position: number, block: string) {
  const at = Math.max(0, Math.min(position, source.length));
  const before = source.slice(0, at), after = source.slice(at);
  const lead = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const tail = !after ? '\n' : after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
  return before + lead + block + tail + after;
}
