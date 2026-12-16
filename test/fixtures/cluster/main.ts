// Run by test/cluster.test.ts (as source, bundled and compiled): an app under Bunavel.cluster().
// Each worker prints `ready <index> <count> <pid> <POOL_MAX>` once it listens. Settings come from
// env so the compiled copy needs no rebuild per case:
// - PORT, WORKERS, GRACE, MAX_RESTARTS, RESTART_DELAY: the port and cluster options;
// - CRASH=1: every worker exits with code 3 right after starting (a crash loop);
// - IGNORE_TERM=1: workers ignore SIGTERM, so only SIGKILL stops them.
import { Bunavel, clusterShare, Controller, Get, Module } from 'bunavel';

@Controller()
class PidController {
  @Get('/pid')
  pid() {
    return {
      pid: process.pid,
      pool: process.env.POOL_MAX,
      marker: process.env.BUNAVEL_WORKER_INDEX ?? null,
    };
  }
}

@Module({ controllers: [PidController] })
class AppModule {}

const num = (name: string) => (process.env[name] ? Number(process.env[name]) : undefined);

await Bunavel.cluster(
  async ({ index, count }) => {
    if (process.env.CRASH === '1') process.exit(3);

    const app = await Bunavel.create(AppModule);

    if (process.env.IGNORE_TERM === '1') process.on('SIGTERM', () => {});
    else app.enableShutdownHooks();

    await app.listen({ port: Number(process.env.PORT), hostname: '127.0.0.1' });
    console.log(`ready ${index} ${count} ${process.pid} ${process.env.POOL_MAX}`);
  },
  {
    workers: num('WORKERS'),
    gracePeriod: num('GRACE'),
    maxRestarts: num('MAX_RESTARTS'),
    restartDelay: num('RESTART_DELAY') ?? 50,
    env: (worker) => ({ POOL_MAX: String(clusterShare(10, worker)) }),
  },
);
