import type { FastifyInstance } from 'fastify';
import { row, run, json, defaults } from '../db.ts';
import { tick } from '../engine/index.ts';
import { bad, body } from '../http.ts';
import { settingKeys } from '../schemas.ts';

const DEFAULT_ROLE_PROMPT = 'Define the responsibilities and quality bar for this role.';

/** Role catalog, role prompts and global manager settings. */
export async function configurationRoutes(app: FastifyInstance) {
  app.post('/api/roles/catalog', async (req: any, reply) => {
    const key = String(body(req).key || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
    const name = String(body(req).name || '').trim();
    if (!key || !name) return bad(reply, 'Role name required');
    run('INSERT OR REPLACE INTO role_catalog(key,name,icon) VALUES (?,?,?)', key, name, String(body(req).icon || '✦'));
    run('INSERT OR IGNORE INTO role_profiles(role,project_id,instructions) VALUES (?,0,?)', key, DEFAULT_ROLE_PROMPT);
    return { key, name };
  });

  app.put('/api/roles/:role/:project', async (req: any, reply) => {
    const { role, project } = req.params;
    if (!/^[a-z0-9_-]+$/.test(role) || typeof body(req).instructions !== 'string') return bad(reply, 'Invalid role');
    run('INSERT OR IGNORE INTO role_catalog(key,name,icon) VALUES (?,?,?)', role, role, '✦');
    run('INSERT INTO role_profiles(role,project_id,instructions) VALUES (?,?,?) ON CONFLICT(role,project_id) DO UPDATE SET instructions=excluded.instructions', role, Number(project), body(req).instructions);
    return { ok: true };
  });

  app.post('/api/roles/:role/:project/reset', async (req: any, reply) => {
    const { role, project } = req.params;
    if (!row('SELECT 1 FROM role_catalog WHERE key=?', role)) return bad(reply, 'Invalid role');
    if (Number(project) === 0) run('UPDATE role_profiles SET instructions=? WHERE role=? AND project_id=0', defaults[role] || DEFAULT_ROLE_PROMPT, role);
    else run('DELETE FROM role_profiles WHERE role=? AND project_id=?', role, Number(project));
    return { ok: true };
  });

  app.put('/api/settings', async (req: any, reply) => {
    const b = body(req);
    for (const [key, value] of Object.entries(b)) {
      if (!settingKeys.includes(key)) return bad(reply, 'Invalid setting');
      run('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, json(value));
    }
    void tick();
    return { ok: true };
  });
}
