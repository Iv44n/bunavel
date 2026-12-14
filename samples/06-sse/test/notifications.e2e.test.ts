import { describe, expect, test } from 'bun:test';
import { Test, request } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { NotificationsHub } from '../src/notifications/notifications.hub';

const compile = () => Test.createTestingModule(AppModule).compile();

/** Reads a stream's chunks until `until` matches the text so far. */
async function readUntil(body: ReadableStream<Uint8Array>, until: RegExp): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = '';

  while (!until.test(text)) {
    const { value, done } = await reader.read();

    if (done) break;

    text += decoder.decode(value, { stream: true });
  }

  reader.releaseLock();

  return text;
}

describe('SSE (e2e)', () => {
  test('a finite @Sse() stream: headers, framing and the end of the stream', async () => {
    await using app = await compile();

    // request() reads the whole body, which works for a stream that ends.
    const res = await request(app)
      .get('/notifications/countdown')
      .query({ from: '2', delay: '0' })
      .expect(200)
      .expect('content-type', 'text/event-stream')
      .expect('cache-control', 'no-cache');

    expect(res.text).toBe(
      ':\n\n' +
        'event: tick\nid: 2\ndata: {"n":2}\n\n' +
        'event: tick\nid: 1\ndata: {"n":1}\n\n' +
        'event: done\ndata: liftoff\n\n',
    );
  });

  test('the query is validated before the stream starts', async () => {
    await using app = await compile();

    await request(app)
      .get('/notifications/countdown')
      .query({ from: '99' })
      .expect(400)
      .expect('content-type', /application\/json/);
  });

  test('sse() from an ordinary @Get() route', async () => {
    await using app = await compile();

    await request(app)
      .get('/notifications/hello')
      .expect(200, ':\n\ndata: hello\n\ndata: from\n\ndata: sse()\n\n');
  });

  test('a live stream gets published notifications and unsubscribes on disconnect', async () => {
    await using app = await compile();
    const hub = app.get(NotificationsHub);
    const client = new AbortController();

    // app.handle() returns the Response as soon as the stream starts; read it ourselves.
    const res = await app.handle(
      new Request('http://localhost/notifications/stream?topic=orders', { signal: client.signal }),
    );
    const body = res.body;

    if (!body) throw new Error('expected a streamed body');

    expect(await readUntil(body, /retry: 3000\n\n/)).toContain('retry: 3000');
    expect(hub.subscriberCount).toBe(1);

    await request(app)
      .post('/notifications')
      .send({ topic: 'chat', message: 'filtered out' })
      .expect(202);
    await request(app)
      .post('/notifications')
      .send({ topic: 'orders', message: 'order #1 shipped' })
      .expect(202);

    const events = await readUntil(body, /order #1 shipped.*\n\n/);

    expect(events).toContain('event: notification\nid: 2\n');
    expect(events).not.toContain('filtered out');

    client.abort();
    await body.cancel().catch(() => {});

    // The generator's finally runs once the abort reaches it: poll rather than guess a delay.
    const deadline = Date.now() + 2000;

    while (hub.subscriberCount > 0 && Date.now() < deadline) await Bun.sleep(5);

    expect(hub.subscriberCount).toBe(0);
  });
});
