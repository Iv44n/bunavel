// Bundled with a source map and started as the entry file (`bun dist/x.js`), where Bun leaves
// the bundle's frames unmapped. Prints the exception event's attributes as JSON. Usage:
//   bun <bundle> <source context root>
import { Bunavel, Module } from 'bunavel';
import { InMemorySpanExporter, Telemetry, TelemetryModule, trace } from 'bunavel/telemetry';

function explode(): never {
  throw new Error('exploded in a bundle'); // line 8
}

const exporter = new InMemorySpanExporter();

@Module({
  imports: [
    TelemetryModule.forRoot({
      tracing: { exporter, errors: { sourceContext: { root: process.argv[2] } } },
      metrics: false,
    }),
  ],
})
class AppModule {}

const app = await Bunavel.create(AppModule);

await app.init();

try {
  trace.startActiveSpan('work', () => explode());
} catch {}

await app.get(Telemetry).forceFlush();
console.log(JSON.stringify(exporter.find('work')?.events[0]?.attributes ?? {}));
await app.close();
