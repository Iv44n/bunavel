import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { MailTransportError, testTransport } from 'bunavel/mail';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';

// No service needed: the test transport keeps every accepted message in memory, fully rendered.
describe('mail (e2e, test transport)', () => {
  const outbox = testTransport();
  let app: TestingModule;

  beforeAll(async () => {
    app = await Test.createTestingModule({
      imports: [AppModule.forRoot({ transport: outbox })],
    }).compile();
    await app.init();
  });

  afterAll(() => app?.close());

  beforeEach(() => outbox.clear());

  test('signing up sends the welcome template', async () => {
    await request(app)
      .post('/signup')
      .send({ name: 'Ada', email: 'ada@example.com' })
      .expect(201, { email: 'ada@example.com', mail: { id: 'test-1', transport: 'test' } });

    const mail = outbox.to('ada@example.com')[0]!;

    expect(mail.from).toEqual({ name: 'Cats Shelter', address: 'hello@example.com' });
    expect(mail.to).toEqual([{ name: 'Ada', address: 'ada@example.com' }]);
    expect(mail.subject).toBe('Welcome, Ada');
    expect(mail.html).toContain('Welcome, <!-- -->Ada<!-- -->!');
    expect(mail.html).toContain('href="https://example.com/cats"');
    // The text part comes from the template; the footer is marked data-skip-in-text.
    expect(mail.text).toContain('WELCOME, ADA!');
    expect(mail.text).not.toContain('Sent by Cats Shelter');
    expect(mail.html).toContain('Sent by Cats Shelter');
  });

  test('an order sends a receipt with an attachment and an idempotency key', async () => {
    const { order, receipt } = await request(app)
      .post('/orders')
      .send({ email: 'grace@example.com', item: 'Cat tree', total: 89.9 })
      .expect(201)
      .json<{ order: { id: string }; receipt: { queued: boolean; idempotencyKey: string } }>();

    expect(receipt).toMatchObject({ queued: false, idempotencyKey: `order-${order.id}-receipt` });
    const mail = outbox.last!;

    expect(mail.text).toBe('Thanks for your order of Cat tree. Total: €89.90.');
    expect(mail.idempotencyKey).toBe(`order-${order.id}-receipt`);
    expect(mail.attachments[0]?.filename).toBe('receipt.txt');
    expect(new TextDecoder().decode(mail.attachments[0]?.content)).toContain('Cat tree\n€89.90');
  });

  test('a retryable failure (a 503) is retried by the mailer', async () => {
    outbox.failNext(new MailTransportError('test', 'busy', { status: 503, retryable: true }));
    await request(app).post('/signup').send({ name: 'Lin', email: 'lin@example.com' }).expect(201);

    // Two calls: the failed attempt and the retry. One message was delivered.
    expect(outbox.calls).toBe(2);
    expect(outbox.sent).toHaveLength(1);
  });

  test('the preview renders the template without sending it', async () => {
    const html = await request(app)
      .get('/signup/preview?name=Grace')
      .expect(200)
      .expect('content-type', /text\/html/)
      .text();

    expect(html).toContain('Welcome, <!-- -->Grace');
    expect(outbox.sent).toHaveLength(0);
  });

  test('invalid input is refused before anything is sent', async () => {
    await request(app).post('/signup').send({ name: 'Ada', email: 'not-an-email' }).expect(400);
    expect(outbox.calls).toBe(0);
  });
});
