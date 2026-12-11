// Run as its own process by test/microservices-limits.test.ts: a second copy of @bunavel/http
// (as two installed versions would give) still reaches the microservices host, which is
// bound to the first copy. Prints one line per check.
import { cpSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Module } from 'bunavel';
import { createClient, MessagePattern, Transport } from 'bunavel/microservices';

const http = join(import.meta.dir, '../../packages/http');
const dir = mkdtempSync(join(tmpdir(), 'bunavel-http-copy-'));

try {
  cpSync(join(http, 'src'), join(dir, 'src'), { recursive: true });
  cpSync(join(http, 'package.json'), join(dir, 'package.json'));
  symlinkSync(join(http, 'node_modules'), join(dir, 'node_modules'));
  const copy = (await import(join(dir, 'src/index.ts'))) as typeof import('bunavel');

  @copy.Controller()
  class Plus {
    @MessagePattern('plus')
    plus(n: number) {
      return n + 1;
    }
  }
  @Module({ controllers: [Plus] })
  class AppModule {}

  const options = { transport: Transport.TCP, options: { host: '127.0.0.1', port: 0 } } as const;
  const app = await copy.Bunavel.create(AppModule);
  const hybrid = app.connectMicroservice(options);

  await app.startAllMicroservices();
  const client = createClient({
    transport: Transport.TCP,
    options: { host: '127.0.0.1', port: hybrid.port! },
  });

  console.log(`hybrid: ${String(await client.send('plus', 41))}`);
  await client.close();
  await app.close();

  const standalone = await copy.Bunavel.createMicroservice(AppModule, options);

  await standalone.listen();
  const second = createClient({
    transport: Transport.TCP,
    options: { host: '127.0.0.1', port: standalone.port! },
  });

  console.log(`standalone: ${String(await second.send('plus', 1))}`);
  await second.close();
  await standalone.close();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
