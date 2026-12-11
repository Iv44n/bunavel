// Elysia's .ws(): Elysia parses JSON text frames itself; the handler dispatches on `event`
// and sends the reply, as a gateway would.
import { Elysia } from 'elysia';

const PORT = Number(process.env.PORT ?? 4000);

type Message = { event?: string; data?: unknown };

new Elysia()
  .get('/health', () => 'ok')
  .ws('/ws', {
    message(ws, message) {
      const msg = message as Message;

      if (msg.event === 'echo') ws.send({ event: 'echo', data: msg.data });
    },
  })
  .listen(PORT);
