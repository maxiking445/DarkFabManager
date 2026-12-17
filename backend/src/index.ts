import { app } from './app.ts';
import { ensureInternalMcp } from './mcp-setup.ts';
import { recover, tick } from './engine/index.ts';
import { initializeAssignees } from './engine/assignees.ts';
import { monitorProviders } from './engine/health.ts';

if (process.env.NODE_ENV !== 'test') {
  // In Docker this process is PID 1, which ignores signals without a handler.
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => process.exit(0));
  recover();
  initializeAssignees();
  monitorProviders();
  setInterval(() => void tick(), 5000);
  void tick();
  void ensureInternalMcp();
  await app.listen({ host: process.env.HOST || '127.0.0.1', port: Number(process.env.PORT) || 3000 });
}

export { app };
