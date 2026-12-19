import { Bunavel } from 'bunavel';
import { AppModule } from './app.module';

// The local disk lives in ./storage (STORAGE_DIR). Its signed URLs point at PUBLIC_URL/downloads,
// signed with STORAGE_URL_SECRET; without one, a random secret is made at startup, so links stop
// working when the app restarts. S3_BUCKET set: an `s3` disk too, configured like Bun's own
// client (S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_REGION).
const port = Number(process.env.PORT ?? 3000);
// Without a trailing slash, so `${publicUrl}/downloads` has no empty segment.
const publicUrl = (process.env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/+$/, '');
const local = {
  root: process.env.STORAGE_DIR ?? `${process.cwd()}/storage`,
  url: `${publicUrl}/downloads`,
  secret:
    process.env.STORAGE_URL_SECRET ??
    Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex'),
};
const bucket = process.env.S3_BUCKET;
const s3 = bucket
  ? {
      bucket,
      endpoint: process.env.S3_ENDPOINT,
      accessKeyId: process.env.S3_ACCESS_KEY_ID,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
      region: process.env.S3_REGION ?? 'us-east-1',
    }
  : undefined;
const app = await Bunavel.create(AppModule.forRoot({ local, s3, keyPrefix: 'sample-41/' }));

app.enableShutdownHooks();
const server = await app.listen(port);

console.log(`sample-41-file-storage listening on ${server.url} (disks: local${s3 ? ', s3' : ''})`);
