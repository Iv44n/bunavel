// Run by test/locks.test.ts in a child process: app.close() is started and nothing else
// keeps the process alive. Its shutdown waits (handover grace, leader hooks) must hold the
// process open until the locks are released, or another instance would wait out the ttl.
import { Bunavel, Module } from 'bunavel';
import {
  LeaderElection,
  LocksModule,
  MemoryLockStore,
  OnOneInstance,
  type LockContext,
  type LockStore,
} from 'bunavel/locks';

const log: string[] = [];
const inner = new MemoryLockStore();
const store: LockStore = {
  acquire: (k, o, t) => inner.acquire(k, o, t),
  renew: (k, o, t) => inner.renew(k, o, t),
  release: (k, o) => {
    log.push(`release ${k}`);

    return inner.release(k, o);
  },
};

class Jobs {
  @OnOneInstance({ key: 'exit-job' })
  async tick() {}
}

@LeaderElection('exit-leader')
class Leader {
  async onLeadershipAcquired(lock: LockContext) {
    while (!lock.signal.aborted) await Bun.sleep(20);

    await Bun.sleep(100); // cleanup after the signal
    log.push('hook returned');
  }
}

@Module({
  imports: [
    LocksModule.forRoot({
      store,
      handoverGrace: 300,
      logger: { debug() {}, warn() {}, error() {} },
    }),
  ],
  providers: [Jobs, Leader],
})
class AppModule {}

const app = await Bunavel.create(AppModule);

await app.init();
await app.get(Jobs).tick();
await Bun.sleep(50);
process.on('exit', () => console.log(JSON.stringify(log)));
void app.close().then(() => log.push('closed'));
