import { row, rows, run, transaction } from '../db.ts';
import type { AgentOutput, SpecOverride } from '../agents.ts';
import { comment } from './events.ts';

/** Every other ticket of the project, whatever its status (completed ones included), with the fields clarification must check against. */
export function relatedTicketContext(ticket: any) {
  const amendments = rows('SELECT ticket_id,source_ticket_id,previous,new_behavior,scope,reason,unchanged,created_at FROM spec_amendments ORDER BY id');
  const links = rows('SELECT ticket_low,ticket_high FROM ticket_links');
  return rows('SELECT id,title,status,ticket_type,description,desired_behavior,unacceptable_behavior,acceptance FROM tickets WHERE project_id=? AND id!=? ORDER BY id', ticket.project_id, ticket.id).map(t => ({
    ...t,
    linked: links.some(l => (l.ticket_low === ticket.id && l.ticket_high === t.id) || (l.ticket_high === ticket.id && l.ticket_low === t.id)),
    amendments: amendments.filter(a => a.ticket_id === t.id)
  }));
}

export const clarificationRules = `\n\nSPECIFICATION CONSISTENCY (clarification only): "Related tickets" lists every other ticket of the project in any status, including Done. Review this ticket against all relevant ones (functionality, components, requirements, existing links): descriptions, desired and unacceptable behavior and acceptance criteria, plus their "amendments" (the effective specification is the original plus amendments). Detect contradictions, incompatible behavior, regressions of implemented behavior and acceptance criteria this ticket would invalidate. Never assume the newer ticket wins and never modify unrelated criteria. Return: "related" = numbers of related tickets (non-blocking links, never dependencies); "specConflicts" = one entry per unresolved conflict, naming the affected tickets, the clash and the available options, whenever the intended behavior is unclear; "overrides" = intentional overrides (ticket_id, previous requirement, new_behavior, scope, reason, unchanged requirements). An override only counts once an explicit human comment on this ticket declares it (mention the affected DF number and the word override); without it, report it in specConflicts as a question instead. Do not repeat questions a human already answered in the comments.`;

/** A human comment on the ticket that explicitly declares an override of the affected ticket. */
export function overrideConfirmed(ticketId: number, affected: number) {
  const humans = rows("SELECT body FROM comments WHERE ticket_id=? AND author_kind='human'", ticketId);
  const mention = new RegExp(`(?:DF-|#)${affected}(?!\\d)`, 'i');
  return humans.some(c => /overrid/i.test(c.body) && mention.test(c.body));
}

const valid = (o: SpecOverride) => Number.isInteger(o?.ticket_id) && typeof o.previous === 'string' && typeof o.new_behavior === 'string';

/**
 * Applies the specification results of a clarification run. Returns true when the ticket must stay in Ready Check
 * because of an unresolved conflict (human action required); false when it may proceed.
 */
export function applySpecification(ticket: any, out: AgentOutput, author: string, identity: any): boolean {
  const exists = (id: number) => !!row('SELECT 1 FROM tickets WHERE id=? AND project_id=?', id, ticket.project_id);
  const related = [...new Set((out.related ?? []).filter(id => Number.isInteger(id) && id !== ticket.id && exists(id)))];
  const overrides = (out.overrides ?? []).filter(valid).filter(o => o.ticket_id !== ticket.id && exists(o.ticket_id));
  const unconfirmed = overrides.filter(o => !overrideConfirmed(ticket.id, o.ticket_id));
  const confirmed = overrides.filter(o => !unconfirmed.includes(o));
  const questions = [...(out.specConflicts ?? [])];
  for (const o of unconfirmed) questions.push(`DF-${o.ticket_id}: this ticket would override "${o.previous}" with "${o.new_behavior}" (scope: ${o.scope}; reason: ${o.reason}). Options: (A) confirm the override with a comment mentioning DF-${o.ticket_id} and "override", (B) change this ticket to keep the existing requirement.`);
  transaction(() => {
    for (const other of [...related, ...overrides.map(o => o.ticket_id)])
      run('INSERT OR IGNORE INTO ticket_links(ticket_low,ticket_high) VALUES (?,?)', Math.min(ticket.id, other), Math.max(ticket.id, other));
    for (const o of confirmed) {
      const added = run('INSERT OR IGNORE INTO spec_amendments(ticket_id,source_ticket_id,previous,new_behavior,scope,reason,unchanged) VALUES (?,?,?,?,?,?,?)',
        o.ticket_id, ticket.id, o.previous, o.new_behavior, o.scope ?? '', o.reason ?? '', o.unchanged ?? '');
      if (!added.changes) continue;
      comment(o.ticket_id, 'Manager', `Specification amendment from DF-${ticket.id} (append-only; the original requirements and the ticket status are unchanged).\nPrevious: ${o.previous}\nNew: ${o.new_behavior}\nScope: ${o.scope}\nReason: ${o.reason}\nUnchanged: ${o.unchanged}`);
      comment(ticket.id, author, `Override of DF-${o.ticket_id} documented.\nPrevious: ${o.previous}\nNew: ${o.new_behavior}\nScope: ${o.scope}\nReason: ${o.reason}\nUnchanged: ${o.unchanged}`, identity);
    }
    if (questions.length) {
      run('INSERT OR REPLACE INTO spec_conflicts(ticket_id,detail) VALUES (?,?)', ticket.id, questions.join('\n'));
      comment(ticket.id, author, [`Specification conflict: ${out.summary}`, ...questions.map(q => `- ${q}`)].join('\n'), identity);
    } else {
      run('DELETE FROM spec_conflicts WHERE ticket_id=?', ticket.id);
      if (related.length || out.outcome === 'pass') comment(ticket.id, author, `Specification review: related tickets ${related.length ? related.map(id => `DF-${id}`).join(', ') : 'none'}; conflicts: none; confirmed overrides: ${confirmed.length ? confirmed.map(o => `DF-${o.ticket_id}`).join(', ') : 'none'}.`, identity);
    }
  });
  return questions.length > 0;
}
