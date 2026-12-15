import { app } from './app.ts';
import { recover, tick } from './engine/index.ts';

if (process.env.NODE_ENV !== 'test') {
  recover();
  setInterval(() => void tick(), 5000);
  void tick();
  await app.listen({ host: process.env.HOST || '127.0.0.1', port: Number(process.env.PORT) || 3000 });
}

export { app };
