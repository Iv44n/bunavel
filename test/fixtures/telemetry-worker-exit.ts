// Run by telemetry-worker.test.ts in its own process: spans exported through the export worker
// to the collector at argv[2]. `mode` (argv[3]): `shutdown` ends one span and shuts down (it
// must arrive), `idle` exports once and returns (the idle worker must not hold the process).
import {
  BatchSpanProcessor,
  OtlpWorkerExporter,
  SpanKind,
  SpanStatusCode,
  type SpanData,
} from 'bunavel/telemetry';

const [url, mode] = process.argv.slice(2);
const now = Bun.nanoseconds();
const span: SpanData = {
  name: `exit-${mode}`,
  kind: SpanKind.INTERNAL,
  traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
  spanId: '00f067aa0ba902b7',
  parentSpanId: undefined,
  traceState: undefined,
  traceFlags: 1,
  startNs: now - 1000,
  endNs: now,
  attributes: {},
  events: [],
  links: [],
  status: { code: SpanStatusCode.UNSET },
  droppedAttributes: 0,
  droppedEvents: 0,
};
const exporter = new OtlpWorkerExporter(
  'traces',
  { url: `${url}/v1/traces`, headers: {}, protocol: 'http/json', timeoutMs: 2000 },
  [],
);

if (mode === 'idle') {
  let result = await exporter.export([span], AbortSignal.timeout(2000));

  // A network error is retried, as the batch processor would.
  for (let i = 0; i < 2 && !result.ok && result.retryable; i++)
    result = await exporter.export([span], AbortSignal.timeout(2000));

  console.log(JSON.stringify(result));
} else {
  const processor = new BatchSpanProcessor(exporter, {
    maxQueueSize: 100,
    maxExportBatchSize: 10,
    scheduledDelayMillis: 60_000,
    exportTimeoutMillis: 5000,
  });

  processor.onEnd(span);
  await processor.shutdown();
  console.log(JSON.stringify(processor.stats));
}
