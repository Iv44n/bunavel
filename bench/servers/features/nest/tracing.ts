// The OpenTelemetry Node SDK with the instrumentations a Nest app gets from auto-instrumentation
// (HTTP, Express, Fastify, Nest), loaded before the app: `node --import ./dist/tracing.js` or
// `bun --preload ./tracing.ts`. Spans go through a batch processor to an exporter that only counts.
import { GROUP, countingExporter } from '../shared';

if (GROUP === 'tracing' || GROUP === 'all') {
  if (typeof Bun === 'undefined') {
    // ESM modules (Nest 12 is ESM) are only patched through import-in-the-middle's loader hook.
    const { register } = await import('node:module');

    register('@opentelemetry/instrumentation/hook.mjs', import.meta.url);
  }

  const { NodeSDK } = await import('@opentelemetry/sdk-node');
  const { BatchSpanProcessor } = await import('@opentelemetry/sdk-trace-base');
  const { HttpInstrumentation } = await import('@opentelemetry/instrumentation-http');
  const { ExpressInstrumentation } = await import('@opentelemetry/instrumentation-express');
  const { NestInstrumentation } = await import('@opentelemetry/instrumentation-nestjs-core');
  const { FastifyOtelInstrumentation } = await import('@fastify/otel');
  const sdk = new NodeSDK({
    serviceName: 'bench',
    spanProcessors: [new BatchSpanProcessor(countingExporter)],
    instrumentations: [
      new HttpInstrumentation(),
      new ExpressInstrumentation(),
      new NestInstrumentation(),
      new FastifyOtelInstrumentation({ registerOnInitialization: true }),
    ],
    metricReaders: [],
  });

  sdk.start();
}
