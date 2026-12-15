import type { FastifyInstance } from 'fastify';
import { row, run, json } from '../db.ts';
import { bad, body, params } from '../http.ts';
import { agentSchema } from '../schemas.ts';
import { normalizedAgent } from '../serializers.ts';

const COLUMNS = 'name=?,role=?,provider=?,model=?,avatar=?,instructions=?,capabilities=?,permissions=?,roles=?,enabled=?,thinking_level=?';

function agentValues(payload: unknown) {
  const a = normalizedAgent(payload);
  return [
    a.name, a.role, a.provider, a.model, a.avatar, a.instructions, a.capabilities,
    json(a.permissions || {}), json(a.roles), a.enabled === false || a.enabled === 0 ? 0 : 1, a.thinking_level
  ] as (string | number)[];
}

export async function agentRoutes(app: FastifyInstance) {
  app.post('/api/agents', async (req: any, reply) => {
    const parsed = agentSchema.safeParse(body(req));
    if (!parsed.success) return bad(reply, 'Invalid agent profile');
    const id = run('INSERT INTO agent_profiles(name,role,provider,model,avatar,instructions,capabilities,permissions,roles,enabled,thinking_level) VALUES (?,?,?,?,?,?,?,?,?,?,?)', ...agentValues(parsed.data)).lastInsertRowid;
    return reply.code(201).send({ id: Number(id) });
  });

  app.put('/api/agents/:id', async (req: any, reply) => {
    const parsed = agentSchema.safeParse(body(req));
    if (!parsed.success) return bad(reply, 'Invalid agent profile');
    if (!row('SELECT 1 FROM agent_profiles WHERE id=?', params(req))) return bad(reply, 'Agent not found', 404);
    run(`UPDATE agent_profiles SET ${COLUMNS} WHERE id=?`, ...agentValues(parsed.data), params(req));
    return { ok: true };
  });
}
