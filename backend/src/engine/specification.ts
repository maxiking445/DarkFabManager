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

export const clarificationRules = `\n\nSPECIFICATION CONSISTENCY (clarification only): "Related tickets" lists every other ticket of the project in any status, including Done. Review this ticket against all relevant ones (functionality, components, requirements, existing links): descriptions, desired and unacceptable behavior and acceptance criteria, plus their "amendments" (the effective specification is the original plus amendments). Detect contradictions, incompatible behavior, regressions of implemented behavior and acceptance criteria this ticket would invalidate. Never assume the newer ticket wins and never modify unrelated criteria. Return: "related" = numbers of related tickets (non-blocking links, never dependencies); "specConflicts" = one entry per unresolved conflict, naming the affected tickets, the clash and the available options, whenever the intended behavior is unclear (use specConflicts, not conflicts, for clashing requirements); "overrides" = intentional overrides (ticket_id, previous requirement, new_behavior, scope, reason, unchanged requirements). An override only counts once a human comment on this ticket contains the line "Confirm override DF-<number>"; still list an unconfirmed one in overrides, and the manager asks the human. Do not repeat questions a human already answered in the comments.`;

/** The only wording that confirms an override; it must stand on its own line. */
export const confirmationPhrase = (affected: number) => `Confirm override DF-${affected}`;

/**
 * True when a human comment on the ticket explicitly declares the override. Free text is never interpreted as approval:
 * only the whole-line declaration counts, and a later human line rejecting the override withdraws it.
 */
export function overrideConfirmed(ticketId: number, affected: number) {
  const reference = `(?:DF-|#)${affected}(?!\\d)`;
  const declaration = new RegExp(`^(?:I )?confirm(?: the)? override(?: of)? ${reference}[.!]?$`, 'i');
  const mention = new RegExp(reference, 'i');
  let confirmed = false;
  for (const { body } of rows("SELECT body FROM comments WHERE ticket_id=? AND author_kind='human' ORDER BY id", ticketId)) {
    for (const line of String(body).split('\n').map(l => l.trim())) {
      if (declaration.test(line)) confirmed = true;
      else if (mention.test(line) && /overrid/i.test(line) && /\b(?:no|not|never|reject\w*|revoke\w*|withdraw\w*|cancel\w*)\b|n['’]t\b/i.test(line)) confirmed = false;
    }
  }
  return confirmed;
}

const valid = (o: SpecOverride) => Number.isInteger(o?.ticket_id) && typeof o.previous === 'string' && typeof o.new_behavior === 'string';

const list = (value: unknown): any[] => Array.isArray(value) ? value : value ? [value] : [];

/**
 * Applies the specification results of a clarification run. Returns true when the ticket must stay in Ready Check
 * because of an unresolved conflict (human action required); false when the normal outcome handling continues.
 * A blocked run can raise a conflict, but never records overrides or lifts an existing gate.
 */
export function applySpecification(ticket: any, out: AgentOutput, author: string, identity: any): boolean {
  const exists = (id: number) => Number.isInteger(id) && id !== ticket.id && !!row('SELECT 1 FROM tickets WHERE id=? AND project_id=?', id, ticket.project_id);
  const reported = list(out.overrides);
  const overrides: SpecOverride[] = reported.filter(o => valid(o) && exists(o.ticket_id));
  const related: number[] = [...new Set([...list(out.related), ...overrides.map(o => o.ticket_id)].filter(exists))];
  const unconfirmed = overrides.filter(o => !overrideConfirmed(ticket.id, o.ticket_id));
  const confirmed = out.outcome === 'blocked' ? [] : overrides.filter(o => !unconfirmed.includes(o));
  // In clarification, "conflicts" are clashing requirements too, so they gate the ticket the same way.
  const questions: string[] = [...list(out.specConflicts), ...list(out.conflicts)].map(String);
  for (const o of unconfirmed) questions.push(`DF-${o.ticket_id}: this ticket would override "${o.previous}" with "${o.new_behavior}" (scope: ${o.scope}; reason: ${o.reason}). Options: (A) confirm it with a comment containing the line "${confirmationPhrase(o.ticket_id)}", (B) change this ticket to keep the existing requirement.`);
  for (const o of reported.filter(o => !overrides.includes(o))) questions.push(`The reported override could not be matched to a ticket and requirement: ${JSON.stringify(o)}. Which ticket and requirement should change, or should the existing ones be kept?`);
  const names = (ids: number[]) => ids.length ? [...new Set(ids)].map(id => `DF-${id}`).join(', ') : 'none';
  transaction(() => {
    for (const other of related)
      run('INSERT OR IGNORE INTO ticket_links(ticket_low,ticket_high) VALUES (?,?)', Math.min(ticket.id, other), Math.max(ticket.id, other));
    for (const o of confirmed) {
      const detail = `Previous: ${o.previous}\nNew: ${o.new_behavior}\nScope: ${o.scope ?? ''}\nReason: ${o.reason ?? ''}\nUnchanged: ${o.unchanged ?? ''}`;
      const added = run('INSERT OR IGNORE INTO spec_amendments(ticket_id,source_ticket_id,previous,new_behavior,scope,reason,unchanged) VALUES (?,?,?,?,?,?,?)',
        o.ticket_id, ticket.id, o.previous, o.new_behavior, o.scope ?? '', o.reason ?? '', o.unchanged ?? '');
      if (!added.changes) continue;
      comment(o.ticket_id, 'Manager', `Specification amendment from DF-${ticket.id} (append-only; the original requirements and the ticket status are unchanged).\n${detail}`);
      comment(ticket.id, author, `Override of DF-${o.ticket_id} documented.\n${detail}`, identity);
    }
    const report = `related tickets: ${names(related)}; confirmed overrides: ${names(confirmed.map(o => o.ticket_id))}`;
    if (questions.length) {
      run('INSERT OR REPLACE INTO spec_conflicts(ticket_id,detail) VALUES (?,?)', ticket.id, questions.join('\n'));
      comment(ticket.id, author, [`Specification conflict: ${out.summary}`, ...questions.map(q => `- ${q}`), `Review: ${report}.`, 'Answer in a comment to run Ready Check again.'].join('\n'), identity);
    } else if (out.outcome === 'pass' && !list(out.questions).length) {
      run('DELETE FROM spec_conflicts WHERE ticket_id=?', ticket.id);
      comment(ticket.id, author, `Specification review: ${report}; conflicts: none.`, identity);
    }
  });
  return questions.length > 0;
}
