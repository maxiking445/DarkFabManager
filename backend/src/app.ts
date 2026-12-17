import Fastify from 'fastify';
import cors from '@fastify/cors';
import { systemRoutes } from './routes/system.ts';
import { integrationRoutes } from './routes/github.ts';
import { projectRoutes } from './routes/projects.ts';
import { ticketRoutes } from './routes/tickets.ts';
import { commentRoutes } from './routes/comments.ts';
import { runRoutes } from './routes/runs.ts';
import { agentRoutes } from './routes/agents.ts';
import { jobRoutes } from './routes/jobs.ts';
import { configurationRoutes } from './routes/roles.ts';
import { mcpRoutes } from './routes/mcp.ts';
import { toolRoutes } from './routes/tools.ts';
import { attachmentRoutes } from './routes/attachments.ts';
import { staticRoutes } from './routes/static.ts';

export const app = Fastify({ logger: process.env.NODE_ENV !== 'test', bodyLimit: 1024 * 1024 });
await app.register(cors, { origin: false });

/** `METHOD /path` of every route, in Fastify's `:param` notation (used by the contract test). */
export const routes: string[] = [];
app.addHook('onRoute', route => {
  for (const method of [route.method].flat()) if (method !== 'HEAD') routes.push(`${method} ${route.url}`);
});

// Every /api route is described by contract/openapi.yaml (see contract.test.ts).
await app.register(systemRoutes);
await app.register(integrationRoutes);
await app.register(projectRoutes);
await app.register(ticketRoutes);
await app.register(commentRoutes);
await app.register(runRoutes);
await app.register(agentRoutes);
await app.register(jobRoutes);
await app.register(configurationRoutes);
await app.register(mcpRoutes);
await app.register(toolRoutes);
await app.register(attachmentRoutes);
await app.register(staticRoutes);
