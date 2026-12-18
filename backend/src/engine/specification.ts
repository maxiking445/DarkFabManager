import { createHash } from 'node:crypto';
import { row, rows, run, transaction } from '../db.ts';
import type { AgentOutput, SpecOverride } from '../agents.ts';
import { comment } from './events.ts';

/** Confirmed amendments of one ticket, oldest first. Its effective specification is the original plus these. */
export function ticketAmendments(ticketId: number) {
  return rows('SELECT source_ticket_id,previous,new_behavior,scope,reason,unchanged,created_at FROM spec_amendments WHERE ticket_id=? ORDER BY id', ticketId);
}

/** Every other ticket of the project, whatever its status (completed ones included), with the fields clarification must check against. */
export function relatedTicketContext(ticket: any) {
  const amendments = rows('SELECT ticket_id,source_ticket_id,previous,new_behavior,scope,reason,unchanged,created_at FROM spec_amendments ORDER BY id');
  const proposals = rows('SELECT affected_id,previous,new_behavior,scope,reason,unchanged FROM spec_proposals WHERE ticket_id=? ORDER BY rowid', ticket.id);
  const links = rows('SELECT ticket_low,ticket_high FROM ticket_links');
  return rows('SELECT id,title,status,ticket_type,description,desired_behavior,unacceptable_behavior,acceptance FROM tickets WHERE project_id=? AND id!=? ORDER BY id', ticket.project_id, ticket.id).map(t => ({
    ...t,
    linked: links.some(l => (l.ticket_low === ticket.id && l.ticket_high === t.id) || (l.ticket_high === ticket.id && l.ticket_low === t.id)),
    amendments: amendments.filter(a => a.ticket_id === t.id),
    proposedOverrides: proposals.filter(o => o.affected_id === t.id).map(({ affected_id, ...proposal }) => proposal)
  }));
}

export const clarificationRules = `\n\nSPECIFICATION CONSISTENCY (clarification only): "Related tickets" lists every other ticket of the project in any status, including Done. Review this ticket against all relevant ones (functionality, components, requirements, existing links): descriptions, desired and unacceptable behavior and acceptance criteria, plus their "amendments" (the effective specification is the original plus amendments). Detect contradictions, incompatible behavior, regressions of implemented behavior and acceptance criteria this ticket would invalidate. Never assume the newer ticket wins and never modify unrelated criteria. Return: "related" = numbers of related tickets (non-blocking links, never dependencies); "specConflicts" = one entry per unresolved conflict, naming the affected tickets as DF-<number>, the clash and the available options, whenever the intended behavior is unclear (use specConflicts, not conflicts, for clashing requirements); "overrides" = intentional overrides (ticket_id, previous requirement, new_behavior, scope, reason, unchanged requirements; every field is required and must not be blank). An override only counts once a human confirms that exact proposed change; still list an unconfirmed one in overrides, and the manager asks the human. "proposedOverrides" holds changes already presented to the human: if yours is the same change, copy its fields verbatim, because different wording is a new proposal that needs a new confirmation. List every override this ticket still makes, including confirmed ones, because only listed ones are recorded. Do not repeat questions a human already answered in the comments. Clashing requirements are an exception to deciding open points yourself: if the intended behavior is unclear, report them in specConflicts even though you could pick an answer. Leave "conflicts" empty for points you have settled and record those in evidence.`;

const normalize = (value: unknown) => String(value ?? '').trim().replace(/\s+/g, ' ');

/** Identifies one exact proposed change, so that a confirmation can never carry over to a different one. */
export const proposalCode = (ticketId: number, o: SpecOverride) => createHash('sha256')
  .update(JSON.stringify([ticketId, o.ticket_id, ...[o.previous, o.new_behavior, o.scope, o.reason, o.unchanged].map(normalize)]))
  .digest('hex').slice(0, 8);

/** The only wording that confirms an override; it must stand on its own line. */
export const confirmationPhrase = (affected: number, code: string) => `Confirm override DF-${affected} [${code}]`;

const declaration = /^(?:I )?confirm(?: the)? override(?: of)? (?:DF-|#)(\d+) \[?([0-9a-f]{8})\]?[.!]?$/i;

/**
 * True while the human's latest word on the ticket is an explicit declaration of this proposed override. Free text is
 * never interpreted, neither as approval nor as harmless: any later human line that is not itself a declaration withdraws
 * the confirmation ("I changed my mind"), as does a later confirmation of a different change to the same requirement.
 */
export function overrideConfirmed(ticketId: number, affected: number, code: string) {
  const alternatives = new Set(rows(`SELECT other.code FROM spec_proposals own JOIN spec_proposals other
    ON other.ticket_id=own.ticket_id AND other.affected_id=own.affected_id AND other.previous=own.previous
    WHERE own.ticket_id=? AND own.code=? AND other.code!=own.code`, ticketId, code).map(o => o.code));
  let confirmed = false;
  for (const { body } of rows("SELECT body FROM comments WHERE ticket_id=? AND author_kind='human' ORDER BY id", ticketId)) {
    for (const line of String(body).split('\n').map(l => l.trim()).filter(Boolean)) {
      const match = line.match(declaration);
      if (!match) confirmed = false;
      else if (Number(match[1]) === affected && match[2].toLowerCase() === code) confirmed = true;
      else if (alternatives.has(match[2].toLowerCase())) confirmed = false;
    }
  }
  return confirmed;
}

const OVERRIDE_FIELDS = ['previous', 'new_behavior', 'scope', 'reason', 'unchanged'] as const;

/** Required details an override leaves out or blank. An incomplete override is never offered for confirmation or recorded. */
const missingFields = (o: any) => OVERRIDE_FIELDS.filter(field => typeof o?.[field] !== 'string' || !o[field].trim());

const list = (value: unknown): any[] => Array.isArray(value) ? value : value ? [value] : [];

/** Ticket numbers named in conflict texts ("DF-4", "ticket #4"). */
const referenced = (texts: string[]) => texts.flatMap(text => [...text.matchAll(/(?:\bDF-|\btickets? #)(\d+)/gi)].map(m => Number(m[1])));

/**
 * True when this change is what the source ticket last recorded for that requirement, so it is neither asked about nor
 * appended again. Returning to an earlier change after a different one is a new decision and gets its own amendment.
 */
function recorded(source: number, o: any) {
  const latest = rows('SELECT previous,new_behavior,scope,reason,unchanged FROM spec_amendments WHERE ticket_id=? AND source_ticket_id=? ORDER BY id', o.affected_id, source)
    .filter(a => normalize(a.previous) === normalize(o.previous)).at(-1);
  const code = (change: any) => proposalCode(source, { ...change, ticket_id: o.affected_id });
  return !!latest && code(latest) === code(o);
}

/**
 * Applies the specification results of a clarification run. Returns true when the ticket must stay in Ready Check
 * because of an unresolved conflict (human action required); false when the normal outcome handling continues.
 * A blocked run can raise a conflict, but never records overrides or lifts an existing gate.
 */
export function applySpecification(ticket: any, out: AgentOutput, author: string, identity: any): boolean {
  const exists = (id: number) => Number.isInteger(id) && id !== ticket.id && !!row('SELECT 1 FROM tickets WHERE id=? AND project_id=?', id, ticket.project_id);
  const reported = list(out.overrides);
  const matched = reported.filter(o => exists(o?.ticket_id));
  const overrides: SpecOverride[] = matched.filter(o => !missingFields(o).length);
  // In clarification, "conflicts" are clashing requirements too, so they gate the ticket the same way.
  const questions: string[] = [...list(out.specConflicts), ...list(out.conflicts)].map(String);
  const related: number[] = [...new Set([...list(out.related), ...matched.map(o => o.ticket_id), ...referenced(questions)].filter(exists))];
  const names = (ids: number[]) => ids.length ? [...new Set(ids)].map(id => `DF-${id}`).join(', ') : 'none';
  for (const o of reported.filter(o => !overrides.includes(o))) questions.push(matched.includes(o)
    ? `DF-${o.ticket_id}: the reported override is incomplete (missing: ${missingFields(o).join(', ')}): ${JSON.stringify(o)}. State the missing details so the complete change can be presented for confirmation, or keep the existing requirement.`
    : `The reported override could not be matched to a ticket: ${JSON.stringify(o)}. Which ticket and requirement should change, or should the existing ones be kept?`);
  transaction(() => {
    // Remember what is put to the human: a confirmation applies to exactly that stored text.
    for (const o of overrides) {
      const code = proposalCode(ticket.id, o);
      run('INSERT OR IGNORE INTO spec_proposals(ticket_id,affected_id,code,previous,new_behavior,scope,reason,unchanged) VALUES (?,?,?,?,?,?,?,?)',
        ticket.id, o.ticket_id, code, o.previous, o.new_behavior, o.scope ?? '', o.reason ?? '', o.unchanged ?? '');
      if (!recorded(ticket.id, { ...o, affected_id: o.ticket_id }) && !overrideConfirmed(ticket.id, o.ticket_id, code))
        questions.push(`DF-${o.ticket_id}: this ticket would override "${o.previous}" with "${o.new_behavior}" (scope: ${o.scope}; reason: ${o.reason}; unchanged: ${o.unchanged}). Options: (A) confirm exactly this change with the line "${confirmationPhrase(o.ticket_id, code)}" as your last word on this ticket (other text written after it withdraws the confirmation), (B) change this ticket to keep the existing requirement.`);
    }
    // Only changes this run still reports are recorded. A confirmed one it dropped goes back to the human instead of vanishing.
    const listed = new Set(overrides.map(o => proposalCode(ticket.id, o)));
    const stored = out.outcome === 'blocked' ? [] : rows('SELECT affected_id,code,previous,new_behavior,scope,reason,unchanged FROM spec_proposals WHERE ticket_id=? ORDER BY rowid', ticket.id)
      .filter(o => !missingFields(o).length && overrideConfirmed(ticket.id, o.affected_id, o.code));
    const confirmed = stored.filter(o => listed.has(o.code));
    for (const o of stored.filter(o => !listed.has(o.code) && !recorded(ticket.id, o)))
      questions.push(`DF-${o.affected_id}: you confirmed overriding "${o.previous}" with "${o.new_behavior}", but this clarification no longer lists that change, so it was not recorded. Options: (A) keep the existing requirement (say so in a comment), (B) still apply it: comment with only the line "${confirmationPhrase(o.affected_id, o.code)}".`);
    for (const other of related)
      run('INSERT OR IGNORE INTO ticket_links(ticket_low,ticket_high) VALUES (?,?)', Math.min(ticket.id, other), Math.max(ticket.id, other));
    for (const o of confirmed) {
      const detail = `Previous: ${o.previous}\nNew: ${o.new_behavior}\nScope: ${o.scope}\nReason: ${o.reason}\nUnchanged: ${o.unchanged}`;
      if (recorded(ticket.id, o)) continue;
      run('INSERT INTO spec_amendments(ticket_id,source_ticket_id,previous,new_behavior,scope,reason,unchanged) VALUES (?,?,?,?,?,?,?)',
        o.affected_id, ticket.id, o.previous, o.new_behavior, o.scope, o.reason, o.unchanged);
      comment(o.affected_id, 'Manager', `Specification amendment from DF-${ticket.id} (append-only; the original requirements and the ticket status are unchanged).\n${detail}`);
      comment(ticket.id, author, `Override of DF-${o.affected_id} documented.\n${detail}`, identity);
    }
    const report = `related tickets: ${names(related)}; confirmed overrides: ${names(confirmed.map(o => o.affected_id))}`;
    if (questions.length) {
      run('INSERT OR REPLACE INTO spec_conflicts(ticket_id,detail) VALUES (?,?)', ticket.id, questions.join('\n'));
      comment(ticket.id, author, [`Specification conflict: ${out.summary}`, ...questions.map(q => `- ${q}`), `Review: ${report}.`, 'Answer in a comment to run Ready Check again.'].join('\n'), identity);
    } else if (out.outcome === 'pass') {
      run('DELETE FROM spec_conflicts WHERE ticket_id=?', ticket.id);
      comment(ticket.id, author, `Specification review: ${report}; conflicts: none.`, identity);
    }
  });
  return questions.length > 0;
}
