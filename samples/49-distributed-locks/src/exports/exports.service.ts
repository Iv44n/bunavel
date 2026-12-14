import { Injectable, inject, type OnApplicationBootstrap } from 'bunavel';
import { OnOneInstance, WithoutOverlapping, type LockContext } from 'bunavel/locks';
import { SchedulerRegistry } from 'bunavel/schedule';
import { Instance } from '../instance/instance';
import { ExportLog } from './export-log';
import { ExportSchedule } from './export-schedule';
import type { ExportResult, ExportRun } from './interfaces/export-run.interface';

const KEY = 'exports:nightly';

@Injectable()
export class ExportsService implements OnApplicationBootstrap {
  /** How long one export takes, in ms. */
  workMs = 100;
  private readonly log = inject(ExportLog);
  private readonly instance = inject(Instance);
  private readonly schedule = inject(ExportSchedule);
  private readonly scheduler = inject(SchedulerRegistry);

  // The interval comes from the app's options, so the tests can switch it off. With a fixed one,
  // `@Interval(5_000)` on the method does the same.
  onApplicationBootstrap() {
    if (this.schedule.everyMs > 0)
      this.scheduler.addInterval('exports', this.schedule.everyMs, () => this.export()).start();
  }

  /**
   * Called on every instance, but only the one holding the `exports:nightly:owner` lease runs it,
   * and a call made while a run is still going is skipped. A skipped call resolves `undefined`
   * without running the method.
   */
  @OnOneInstance({ key: KEY, context: true })
  @WithoutOverlapping({ key: KEY, context: true })
  async export(lock?: LockContext): Promise<ExportResult | undefined> {
    await Bun.sleep(this.workMs);
    // Aborts with LockLostError if the lease was lost while we worked.
    lock!.signal.throwIfAborted();

    const run = {
      instance: this.instance.id,
      fencingToken: lock!.fencingToken,
      at: new Date().toISOString(),
    };

    return this.log.write(run)
      ? { status: 'written', run }
      : { status: 'fenced-out', fencingToken: run.fencingToken };
  }

  runs(): ExportRun[] {
    return this.log.list();
  }
}
