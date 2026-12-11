// Hono's upgradeWebSocket from hono/bun: parse the frame, dispatch on `event`, send the reply.
import { Hono } from 'hono';
import { upgradeWebSocket, websocket } from 'hono/bun';

const PORT = Number(process.env.PORT ?? 4000);

type Message = { event?: string; data?: unknown };

const app = new Hono()
  .get('/health', (c) => c.text('ok'))
  .get(
    '/ws',
    upgradeWebSocket(() => ({
      onMessage(event, ws) {
        const msg = JSON.parse(String(event.data)) as Message;

        if (msg.event === 'echo') ws.send(JSON.stringify({ event: 'echo', data: msg.data }));
      },
    })),
  );

Bun.serve({ port: PORT, fetch: app.fetch, websocket });
