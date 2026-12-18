// The unhandled-error module evaluated twice, as `bun --hot` does on a change: one set of
// listeners, one record, one print. Usage: bun test/fixtures/unhandled-twice.ts <out file>
import { appendFileSync } from 'node:fs';

type Module = typeof import('../../packages/telemetry/src/errors/unhandled-errors');

const out = process.argv[2] ?? '/dev/null';
const url = new URL('../../packages/telemetry/src/errors/unhandled-errors.ts', import.meta.url)
  .href;
const copies = [
  (await import(`${url}?copy=1`)) as Module,
  (await import(`${url}?copy=2`)) as Module,
];

copies.forEach((copy, i) => {
  copy.watchUnhandledErrors({} as never, {
    exceptions: true,
    rejections: true,
    record: () => {
      appendFileSync(out, `record ${i}\n`);

      return undefined;
    },
  });
});

appendFileSync(out, `listeners ${process.listenerCount('unhandledRejection')}\n`);
void Promise.reject(new Error('rejected twice'));
