import type { FastifyInstance } from 'fastify';
import { bad, body } from '../http.ts';
import { cancelProposal, chat, ChatError, chatRequestSchema, confirmProposal } from '../services/chat.ts';
import { ChatModelError } from '../services/chat-model.ts';

export async function chatRoutes(app: FastifyInstance) {
  app.post('/api/chat/messages', async (req, reply) => {
    const parsed = chatRequestSchema.safeParse(body(req));
    if (!parsed.success) return bad(reply, 'Choose a provider and model and enter a message of up to 8000 characters');
    const abort = new AbortController();
    // The user pressed Stop or closed the tab: end the provider process.
    reply.raw.on('close', () => { if (!reply.raw.writableEnded) abort.abort(); });
    try {
      return await chat(parsed.data, abort.signal);
    } catch (error) {
      if (error instanceof ChatModelError) return bad(reply, error.message, 502);
      req.log.error(error);
      return bad(reply, 'The assistant could not reach DarkFab MCP. Nothing was changed.', 502);
    }
  });

  app.post('/api/chat/proposals/:id/confirm', async (req: any, reply) => {
    try {
      return confirmProposal(String(req.params.id));
    } catch (error) {
      if (error instanceof ChatError) return bad(reply, error.message, error.status);
      throw error;
    }
  });

  app.delete('/api/chat/proposals/:id', async (req: any) => {
    cancelProposal(String(req.params.id));
    return { ok: true };
  });
}
