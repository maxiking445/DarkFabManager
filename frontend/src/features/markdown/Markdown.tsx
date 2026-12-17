import { useId, useMemo, type MouseEvent } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { parseRoute } from '../../lib/navigation.ts';
import { createResolver } from '../../lib/references.ts';
import { TicketPreview } from '../tickets/TicketPreview.tsx';
import { remarkTicketLinks, safeImageUrl, safeLinkUrl } from './rules.ts';

export type OpenTicket = (event: MouseEvent<HTMLAnchorElement>, target: { id: number; project_id: number }) => void;

type Props = {
  source: string;
  /** Opens a ticket link in the current dialog. Without it, links open in a new tab so drafts survive. */
  onOpenTicket?: OpenTicket;
};

/**
 * GitHub-flavored Markdown. Raw HTML is shown as text: react-markdown builds React elements and
 * never injects markup, and every URL passes the rules in rules.ts.
 */
export function Markdown({ source, onOpenTicket }: Props) {
  const { state } = useWorkspace();
  const prefix = useId().replace(/\W/g, '') + '-';
  const resolve = useMemo(() => createResolver(state.projects, state.tickets), [state.projects, state.tickets]);
  return <div className="markdown">
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkBreaks, remarkTicketLinks(resolve)]}
      remarkRehypeOptions={{ clobberPrefix: prefix }}
      urlTransform={(url, key) => key === 'src' ? safeImageUrl(url) : safeLinkUrl(url)}
      components={{
        a({ node: _node, href, children, ...props }) {
          if (!href) return <span>{children}</span>;
          // In-page anchors (footnotes) must not replace the application route in the hash.
          if (href.startsWith('#') && !href.startsWith('#/')) return <a {...props} href={href} onClick={event => {
            event.preventDefault();
            document.getElementById(href.slice(1))?.scrollIntoView({ block: 'nearest' });
          }}>{children}</a>;
          const route = parseRoute(href);
          // Set only on detected references; authors cannot add attributes through Markdown.
          const key = (props as { 'data-ticket-key'?: string })['data-ticket-key'];
          const ticket = key && route.view === 'ticket' ? state.tickets.find(item => item.id === route.selected) : undefined;
          if (ticket) children = <>{children}<TicketPreview ticketKey={key!} ticket={ticket} /></>;
          if (route.view === 'ticket' && !route.invalid && onOpenTicket) {
            return <a {...props} href={href} onClick={event => onOpenTicket(event, { id: route.selected, project_id: route.projectId })}>{children}</a>;
          }
          return <a {...props} href={href} {...(href.startsWith('#') && onOpenTicket ? {} : { target: '_blank', rel: 'noopener noreferrer' })}>{children}</a>;
        },
        img({ node: _node, src, alt }) {
          return src ? <img src={src} alt={alt || ''} /> : <span className="markdown-blocked">{alt || 'image'} (external image not shown)</span>;
        },
        table({ node: _node, ...props }) {
          return <div className="markdown-table"><table {...props} /></div>;
        }
      }}>{source}</ReactMarkdown>
  </div>;
}
