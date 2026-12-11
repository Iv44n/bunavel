// Each transport beyond TCP and in-process has an entry of its own (`bunavel/microservices/kafka`
// ...) that registers it when imported, so a bundle carries only the transports, and optional
// peers, an app imports. The main entry alone must not reach any optional peer.
import { afterAll, describe, expect, test } from 'bun:test';
import { symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO, tempDir } from './fixtures/cli-harness';

// Scripts live in a temp folder whose node_modules links to the repo's, so `bunavel` resolves.
const { dir, cleanup } = tempDir('bunavel-ms-entries-');

afterAll(cleanup);
symlinkSync(join(REPO, 'node_modules'), join(dir, 'node_modules'));
let files = 0;

const script = (source: string) => {
  const file = join(dir, `script-${files++}.ts`);

  writeFileSync(file, source);

  return file;
};

/** Runs a script in a fresh process: the registry of transports is per process. */
function run(source: string) {
  const r = Bun.spawnSync([process.execPath, script(source)], {
    cwd: dir,
    stdout: 'pipe',
    stderr: 'pipe',
  });

  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
}

/** The npm packages a bundle of `source` contains. */
async function bundledPackages(source: string): Promise<string[]> {
  const result = await Bun.build({
    entrypoints: [script(source)],
    target: 'bun',
    outdir: join(dir, 'out'),
    metafile: true,
    throw: false,
  });

  expect(result.success, result.logs.map(String).join('\n')).toBe(true);
  const inputs = result.metafile?.inputs ?? {};
  const names = new Set<string>();

  for (const input of Object.keys(inputs)) {
    const at = input.lastIndexOf('node_modules/');

    if (at < 0) continue;

    const parts = input.slice(at + 'node_modules/'.length).split('/');

    names.add(parts[0]!.startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0]!);
  }

  return [...names].sort();
}

const PEERS = [
  'amqplib',
  'amqp-connection-manager',
  '@platformatic/kafka',
  'mqtt',
  '@nats-io/transport-node',
  '@grpc/grpc-js',
  '@grpc/proto-loader',
];

describe('transport entries', () => {
  test('the main entry bundles no optional peer of any transport', async () => {
    const pkgs = await bundledPackages(
      "import { createClient, Transport } from 'bunavel/microservices';\n" +
        'createClient({ transport: Transport.TCP, options: { port: 1 } });\n',
    );

    for (const peer of PEERS) expect(pkgs).not.toContain(peer);
  });

  test('a transport entry bundles its own peer and no other', async () => {
    const pkgs = await bundledPackages("import 'bunavel/microservices/kafka';\n");

    expect(pkgs).toContain('@platformatic/kafka');

    for (const peer of PEERS.filter((p) => p !== '@platformatic/kafka'))
      expect(pkgs).not.toContain(peer);
  });

  test('a transport that is not imported fails with the entry to import', () => {
    const client = run(
      "import { createClient, Transport } from 'bunavel/microservices';\n" +
        'createClient({ transport: Transport.KAFKA, options: {} });\n',
    );

    expect(client.code).not.toBe(0);
    expect(client.out).toContain(
      "The KAFKA transport isn't loaded. Import its entry once, before creating the client: " +
        "import '@bunavel/microservices/kafka' (or 'bunavel/microservices/kafka')",
    );
    const server = run(
      "import { Bunavel, Module } from 'bunavel';\n" +
        "import { Transport } from 'bunavel/microservices';\n" +
        '@Module({})\nclass AppModule {}\n' +
        'await Bunavel.createMicroservice(AppModule, { transport: Transport.NATS, options: {} });\n',
    );

    expect(server.out).toContain(
      "The NATS transport isn't loaded. Import its entry once, before creating the microservice: " +
        "import '@bunavel/microservices/nats'",
    );
  });

  test('importing an entry registers its transport; gRPC clients are ClientGrpc', () => {
    const r = run(
      "import { createClient, Transport, ClientProxy } from 'bunavel/microservices';\n" +
        "import { KafkaClientTransport } from 'bunavel/microservices/kafka';\n" +
        "import { ClientGrpc } from 'bunavel/microservices/grpc';\n" +
        'const kafka = createClient({ transport: Transport.KAFKA, options: {} });\n' +
        "const grpc = createClient({ transport: Transport.GRPC, options: { package: 'p', protoPath: 'x.proto' } });\n" +
        'console.log(kafka instanceof ClientProxy, grpc instanceof ClientGrpc, typeof KafkaClientTransport);\n',
    );

    expect(r.out.trim()).toBe('true true function');
  });

  test('/all registers every transport, and unknown transports keep their message', () => {
    const r = run(
      "import 'bunavel/microservices/all';\n" +
        "import { createClient, Transport } from 'bunavel/microservices';\n" +
        'for (const t of [Transport.REDIS, Transport.NATS, Transport.RMQ, Transport.MQTT]) createClient({ transport: t } as never);\n' +
        "try { createClient({ transport: 'SMOKE' } as never); } catch (e) { console.log((e as Error).message); }\n",
    );

    expect(r.out.trim()).toBe('Unknown client transport: SMOKE');
  });

  test("a key of Object's prototype ('constructor') is an unknown transport, not a garbled entry", () => {
    const r = run(
      "import { createClient } from 'bunavel/microservices';\n" +
        "try { createClient({ transport: 'constructor' } as never); } catch (e) { console.log((e as Error).message); }\n",
    );

    expect(r.out.trim()).toBe('Unknown client transport: constructor');
  });

  test("microserviceCheck() refuses a transport whose entry isn't imported, where it is written", () => {
    const missing = run(
      "import 'bunavel/microservices';\n" +
        "import { microserviceCheck } from 'bunavel/health';\n" +
        "try { microserviceCheck({ transport: 'KAFKA', options: {} }); console.log('no error'); }\n" +
        'catch (e) { console.log((e as Error).message); }\n',
    );

    expect(missing.out.trim()).toBe(
      "microserviceCheck(): The KAFKA transport isn't loaded. Import its entry once, before creating " +
        "the client: import '@bunavel/microservices/kafka' (or 'bunavel/microservices/kafka'). " +
        'Each transport has its own entry so an app bundles only the transports it uses.',
    );
    const imported = run(
      "import 'bunavel/microservices/kafka';\n" +
        "import { microserviceCheck } from 'bunavel/health';\n" +
        "microserviceCheck({ transport: 'KAFKA', options: {} });\n" +
        "microserviceCheck({ transport: 'TCP', options: {} });\n" +
        "console.log('ok');\n",
    );

    expect(imported.out.trim()).toBe('ok');
  });
});
