// The persisted run history, filtered in the database so that no match depends on what was loaded before.
import type { z } from 'zod';
import { rows } from '../db.ts';
import type { runHistorySchema } from '../schemas.ts';
import { runSummaryView } from '../serializers.ts';

export const RUN_SUMMARY = 'id,ticket_id,role,provider,model,status,result,job_id,job_title,trigger_source,requested_at';

/** The three sources exclude each other. Old global runs without a recorded trigger belong to none. */
const SOURCES = {
  scheduler: "trigger_source='scheduled'",
  manual: "trigger_source='manual'",
  workflow: 'trigger_source IS NULL AND ticket_id!=0'
};

/** The newest `limit` matching runs, plus every older match that is still queued or running. */
export function runHistory({ source, role, limit }: z.infer<typeof runHistorySchema>) {
  const where = ['1', ...(source ? [SOURCES[source]] : []), ...(role ? ['role=?'] : [])].join(' AND ');
  const args = role ? [role] : [];
  const newest = `SELECT id FROM runs WHERE ${where} ORDER BY id DESC LIMIT ?`;
  const found = rows(`SELECT ${RUN_SUMMARY} FROM runs WHERE ${where}
    AND (status IN ('queued','running') OR id IN (${newest})) ORDER BY id DESC`, ...args, ...args, limit);
  const older = rows(`SELECT id FROM runs WHERE ${where} AND status NOT IN ('queued','running') AND id NOT IN (${newest}) LIMIT 1`,
    ...args, ...args, limit);
  return {
    runs: found.map(runSummaryView),
    has_more: older.length > 0,
    roles: rows('SELECT DISTINCT role FROM runs ORDER BY role').map(entry => String(entry.role))
  };
}
