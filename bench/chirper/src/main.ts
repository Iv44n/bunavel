// `serve` | `migrate [--force]`, the CLI the benchmark harness calls.
import { Bunavel, clusterWorker, requestId, securityHeaders } from 'bunavel';
import { AppModule } from './app.module';
import { loadConfig } from './config';
import { DatabaseModule } from './database/database.module';
import { Migrator } from './database/migrator';
import { ErrorFilter } from './http/error.filter';
import { trustHosts } from './http/kernel.middleware';

const REQUEST_ID = /^[a-zA-Z0-9_.:-]{1,128}$/;

/** 32 lowercase hex digits from 16 random bytes. */
function newRequestId(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('hex');
}

/** One server process. Under WEB_CONCURRENCY=N each of the N processes runs this. */
async function serve(): Promise<void> {
  const config = loadConfig();
  const app = await Bunavel.create(AppModule);

  app.use(
    requestId({ validate: (id) => REQUEST_ID.test(id), generate: newRequestId }),
    securityHeaders({
      xFrameOptions: 'SAMEORIGIN',
      xContentTypeOptions: true,
      contentSecurityPolicy: false,
      strictTransportSecurity: false,
      referrerPolicy: false,
      crossOriginOpenerPolicy: false,
      crossOriginResourcePolicy: false,
      crossOriginEmbedderPolicy: false,
      originAgentCluster: false,
      xDnsPrefetchControl: false,
      xDownloadOptions: false,
      xPermittedCrossDomainPolicies: false,
      xXssProtection: false,
    }),
    trustHosts(config.url, config.trustHosts),
  );
  app.useGlobalFilters(ErrorFilter);
  app.enableShutdownHooks();

  const server = await app.listen({
    port: config.port,
    hostname: process.env.HOST ?? '0.0.0.0',
    // Idle keep-alive connections stay open (the edge proxy pools them), as the other ports do.
    idleTimeout: 0,
  });

  if (clusterWorker().index === 0) console.log(`chirper listening on ${server.url}`);
}

async function migrate(force: boolean): Promise<void> {
  const config = loadConfig();

  if (config.env === 'production' && !force)
    throw new Error('Refusing to migrate in production without --force');

  await using ctx = await Bunavel.createApplicationContext(DatabaseModule, { logger: false });
  const ran = await ctx.get(Migrator).run();

  console.log(
    ran.length === 0 ? 'Nothing to migrate.' : ran.map((m) => `Migrated: ${m}`).join('\n'),
  );
}

const [command = 'serve', ...args] = process.argv.slice(2);

// WEB_CONCURRENCY=N (default 1) runs N server processes on the port; Linux spreads connections
// between them. They split DB_MAX_CONNECTIONS (see config.ts).
if (command === 'serve') await Bunavel.cluster(serve);
else if (command === 'migrate') await migrate(args.includes('--force'));
else {
  console.error(`Unknown command: ${command} (expected serve or migrate [--force])`);
  process.exitCode = 2;
}
