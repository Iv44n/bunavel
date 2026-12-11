// Nest 12's HTTP features, one BENCH_GROUP per process. ADAPTER=node|fastify|express picks the
// HTTP adapter; runs on Node (dist/, with --import ./dist/tracing.js) or Bun (--preload ./tracing.ts).
import 'reflect-metadata';
import { Module, VersioningType, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { IdempotencyModule } from '@nestjs/idempotency';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { NodeAdapter } from '@nestjs/platform-node';
import { GROUP, ORIGIN, PORT, needs, pinoDevNull } from '../shared';
import {
  CsrfController,
  ExpressUploadController,
  FastifyUploadController,
  FeaturesController,
  HealthController,
  NodeUploadController,
  PaymentsController,
  SessionController,
  SignedController,
  StreamController,
  VersionedUsers,
} from './controllers';
import { setupExpress } from './express';
import { setupFastify } from './fastify';

const adapter = process.env.ADAPTER ?? 'fastify';
const uploads = {
  express: ExpressUploadController,
  node: NodeUploadController,
  fastify: FastifyUploadController,
};
const groupControllers: Record<string, Function[]> = {
  csrf: [CsrfController],
  signed: [SignedController],
  session: [SessionController],
  'version-uri': [VersionedUsers],
  'version-header': [VersionedUsers],
  idempotency: [PaymentsController],
  sse: [StreamController],
  upload: [uploads[adapter as keyof typeof uploads]],
};

const imports: unknown[] = [];

if (needs('idempotency')) imports.push(IdempotencyModule.forRoot({ allowInMemoryStorage: true }));

if (needs('logger', 'all')) {
  // nestjs-pino: pino-http's access line per request, to a buffered /dev/null destination.
  const { LoggerModule } = await import('nestjs-pino');
  const pino = (await import('pino')).default;

  imports.push(LoggerModule.forRoot({ pinoHttp: { stream: pino.destination(pinoDevNull) } }));
}

@Module({
  imports: imports as never[],
  controllers: [
    HealthController,
    ...(GROUP.startsWith('version') ? [] : [FeaturesController]),
    ...(groupControllers[GROUP] ?? []),
  ] as never[],
})
class AppModule {}

const options = { logger: false as const, bufferLogs: needs('logger', 'all') };
const app: INestApplication =
  adapter === 'express'
    ? await NestFactory.create<NestExpressApplication>(AppModule, options)
    : adapter === 'node'
      ? await NestFactory.create(AppModule, new NodeAdapter(), options)
      : await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), options);

if (needs('logger', 'all')) {
  const { Logger } = await import('nestjs-pino');

  app.useLogger(app.get(Logger));
}

if (adapter === 'fastify') await setupFastify(app as NestFastifyApplication);
else await setupExpress(app);

if (needs('cors', 'all')) app.enableCors({ origin: [ORIGIN], credentials: true });

if (needs('version-uri')) app.enableVersioning({ type: VersioningType.URI });

if (needs('version-header'))
  app.enableVersioning({ type: VersioningType.HEADER, header: 'X-API-Version' });

if (needs('prefix')) app.setGlobalPrefix('api', { exclude: ['health'] });

await app.listen(PORT, '127.0.0.1');
