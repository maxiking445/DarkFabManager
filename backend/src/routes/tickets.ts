import type { FastifyInstance } from 'fastify';
import { body, params, respond } from '../http.ts';
import * as tickets from '../services/tickets.ts';

export async function ticketRoutes(app: FastifyInstance) {
  app.post('/api/tickets', async (req, reply) => respond(reply, () => tickets.createTicket(body(req)), 201));
  app.put('/api/tickets/:id', async (req, reply) => respond(reply, () => tickets.updateTicket(params(req), body(req))));
  app.get('/api/tickets/:id', async (req, reply) => respond(reply, () => tickets.getTicket(params(req))));
  app.put('/api/tickets/:id/assignee', async (req, reply) => respond(reply, () => tickets.setAssignee(params(req), body(req))));
  app.delete('/api/tickets/:id', async (req, reply) => respond(reply, () => tickets.deleteTicket(params(req), req.log)));
  app.get('/api/tickets/search', async (req: any) =>
    tickets.searchTickets(String(req.query?.q || ''), Number(req.query?.project_id) || 0, Number(req.query?.current_project_id) || 0));
  app.post('/api/tickets/:id/links', async (req, reply) => respond(reply, () => tickets.addLink(params(req), Number(body(req).ticket_id)), 201));
  app.delete('/api/tickets/:id/links/:otherId', async (req: any, reply) => respond(reply, () => tickets.removeLink(params(req), Number(req.params.otherId))));
  app.put('/api/tickets/:id/dependencies', async (req, reply) => respond(reply, () => tickets.setDependencies(params(req), body(req).ids)));
  app.post('/api/tickets/:id/move', async (req, reply) => respond(reply, () => tickets.manualMove(params(req), body(req))));
  app.post('/api/projects/:id/tickets/move', async (req, reply) => respond(reply, () => tickets.bulkMove(params(req), req.body, req.log)));
  app.post('/api/tickets/:id/approve', async (req, reply) => respond(reply, () => tickets.approveTicket(params(req))));
  app.post('/api/tickets/:id/move-to-top', async (req, reply) => respond(reply, () => tickets.moveTicketToTop(params(req))));
  app.post('/api/tickets/:id/resume', async (req, reply) => respond(reply, () => tickets.resumeTicket(params(req))));
  app.post('/api/tickets/:id/pause', async (req, reply) => respond(reply, () => tickets.pauseTicket(params(req))));
  app.get('/api/tickets/:id/instructions/:role', async (req: any, reply) => respond(reply, () => tickets.ticketInstructions(params(req), req.params.role)));
}
