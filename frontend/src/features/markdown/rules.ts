// What rendered Markdown may link to, and how KEY-<id> references become links.
import { routeHash } from '../../lib/navigation.ts';
import { linkRanges, splitTokens, type Range, type Resolver } from '../../lib/references.ts';

const ATTACHMENT = /^\/api\/attachments\/[0-9a-f-]{36}\.(png|jpg)$/;

/** Images only come from DarkFab attachments. */
export const safeImageUrl = (url: string) => ATTACHMENT.test(url) ? url : '';

/** HTTP(S) and internal links (`#…` or `/…`, but not protocol-relative). Everything else is dropped. */
export const safeLinkUrl = (url: string) =>
  /^https?:\/\//i.test(url) || url.startsWith('#') || /^\/(?![/\\])/.test(url) ? url : '';

type Node = { type: string; value?: string; url?: string; data?: object; children?: Node[] };

/** Text inside these nodes is never turned into a ticket link. */
const OPAQUE = new Set(['link', 'linkReference', 'code', 'inlineCode']);

/** Nodes whose text does not run on into their neighbours'. */
const BLOCK = new Set(['paragraph', 'heading', 'tableCell', 'code', 'html', 'break']);

/** Remark plugin: links `KEY-<id>` references that resolve to an existing ticket. */
export function remarkTicketLinks(resolve: Resolver) {
  const split = (value: string, ranges: Range[]): Node[] => splitTokens(value, resolve, ranges).map(segment => {
    const text = { type: 'text', value: segment.text };
    if (!('reference' in segment)) return text;
    const { ticket, key } = segment.reference;
    return {
      type: 'link', url: routeHash('ticket', ticket.project_id, ticket.id), children: [text],
      data: { hProperties: {
        className: 'ticket-ref', dataTicketKey: key,
        ariaLabel: `${key}-${ticket.id}: ${ticket.title} (${ticket.status.replaceAll('_', ' ')})`
      } }
    };
  });
  return () => (tree: unknown) => {
    // URLs are matched against the visible text of the whole document, because formatting such as
    // `_a_` splits one address into several text nodes.
    let visible = '';
    const found: { parent: Node; node: Node; start: number }[] = [];
    const walk = (node: Node, opaque: boolean) => {
      if (BLOCK.has(node.type)) visible += '\n';
      if (node.value !== undefined) visible += node.value;
      for (const child of node.children || []) {
        if (child.type === 'text' && !opaque) found.push({ parent: node, node: child, start: visible.length });
        walk(child, opaque || OPAQUE.has(child.type));
      }
      if (BLOCK.has(node.type)) visible += '\n';
    };
    walk(tree as Node, false);
    const ranges = linkRanges(visible);
    for (const { parent, node, start } of found) {
      const local = ranges.map(([from, to]): Range => [from - start, to - start]);
      parent.children!.splice(parent.children!.indexOf(node), 1, ...split(node.value || '', local));
    }
  };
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
