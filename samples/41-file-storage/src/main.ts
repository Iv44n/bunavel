import { Bunavel } from 'bunavel';
import { AppModule } from './app.module';

// The local disk lives in ./storage (STORAGE_DIR). S3_BUCKET set: an `s3` disk too, configured
// like Bun's own client (S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_REGION).
const localRoot = process.env.STORAGE_DIR ?? `${process.cwd()}/storage`;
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
const app = await Bunavel.create(AppModule.forRoot({ localRoot, s3, keyPrefix: 'sample-41/' }));

app.enableShutdownHooks();
const server = await app.listen(Number(process.env.PORT ?? 3000));

console.log(`sample-41-file-storage listening on ${server.url} (disks: local${s3 ? ', s3' : ''})`);
