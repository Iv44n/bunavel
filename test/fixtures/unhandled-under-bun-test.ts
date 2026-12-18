// Run by `bun test` (see telemetry-errors-unhandled.test.ts), not collected by it: a test
// with a telemetry app open (recording rejections too) whose timer throws and whose
// promise rejects. Bun's test runner reports the error itself
// and doesn't dispatch the process error events, so bunavel's exit-owning listener never
// runs and the runner's summary still prints.
import { afterAll, expect, test } from 'bun:test';
import { Bunavel, Module } from 'bunavel';
import { InMemorySpanExporter, TelemetryModule } from 'bunavel/telemetry';

@Module({
  imports: [
    TelemetryModule.forRoot({
      tracing: { exporter: new InMemorySpanExporter(), errors: { unhandled: true } },
      metrics: false,
    }),
  ],
})
class AppModule {}

const app = await Bunavel.create(AppModule);

await app.init();

afterAll(() => app.close());

test('a timer throws while the app is open', async () => {
  setTimeout(() => {
    throw new Error('escaped under bun test');
  }, 1);
  await Bun.sleep(50);
  expect(true).toBe(true);
});

test('a promise rejects with nothing to catch it', async () => {
  void Promise.reject(new Error('rejected under bun test'));
  await Bun.sleep(20);
});

test('the run goes on after them', () => {
  expect(1).toBe(1);
});
