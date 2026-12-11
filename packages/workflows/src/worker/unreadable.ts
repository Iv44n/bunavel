import { saveExecution } from '../engine/execution-save';
import type { WorkflowEngine } from '../engine/workflow-engine';

/** Hand-backs of an instance whose rows don't decode before it is failed. */
const TRIES = 3;

/**
 * @internal Claimed instances whose stored state can't be read (a row that doesn't decode): each
 * is handed back for a lease's time, and after a few tries failed with the reason like any failed
 * execution (children closed, concurrency group freed, `workflow.failed` emitted), so it isn't
 * claimed again and again; `client.retry()` runs it once the row is fixed. The tries are counted
 * per process: a restart (or another worker) starts over, which only delays the failure.
 */
export class UnreadableInstances {
  private readonly tries = new Map<string, number>();

  constructor(private readonly engine: WorkflowEngine) {}

  async handle(id: string, token: string, error: unknown, now: number): Promise<void> {
    const { store, options, registry } = this.engine;
    const tries = (this.tries.get(id) ?? 0) + 1;

    this.tries.set(id, tries);
    const why = `its stored state can't be read: ${(error as Error)?.message ?? String(error)}`;

    if (tries < TRIES) {
      options.logger.error(`workflow instance "${id}": ${why}; handed back, retried later`, error);
      await store.release(token, id, now + options.worker.leaseDuration, now).catch(() => false);

      return;
    }

    this.tries.delete(id);
    options.logger.error(`workflow instance "${id}" failed: ${why}`, error);

    try {
      const record = await store.getInstanceShell(id);

      if (!record) return;

      const def = registry.find(record.name, record.version) ?? { concurrency: undefined };
      const source = { record, token, customStatus: undefined, waitsRows: true, released: false };

      await saveExecution(this.engine, source, def, {
        status: 'failed',
        error: { name: 'WorkflowError', message: why },
      });
    } catch (failure) {
      options.logger.error(`failing workflow instance "${id}" failed`, failure);
    }
  }
}
