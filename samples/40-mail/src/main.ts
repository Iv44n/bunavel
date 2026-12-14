import { Bunavel } from 'bunavel';
import { logTransport, resend } from 'bunavel/mail';
import { AppModule } from './app.module';

// RESEND_API_KEY set: mail goes out through Resend. Unset: each message is printed, which is
// only allowed outside production. REDIS_URL set: receipts are queued and sent by a worker.
const apiKey = process.env.RESEND_API_KEY;
const redisUrl = process.env.REDIS_URL;

if (!apiKey && process.env.NODE_ENV === 'production')
  throw new Error('RESEND_API_KEY is required in production (mail would only be printed)');

const transport = apiKey ? resend({ apiKey }) : logTransport();
const from = process.env.MAIL_FROM;
const app = await Bunavel.create(AppModule.forRoot({ from, transport, redisUrl }));

app.enableShutdownHooks();
const server = await app.listen(Number(process.env.PORT ?? 3000));

console.log(
  `sample-40-mail listening on ${server.url} (transport: ${transport.name}, receipts: ${redisUrl ? 'queued' : 'sent now'})`,
);
