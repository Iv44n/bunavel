import type { SQL } from 'bun';
import { Batcher, type Batched } from './batcher';
import { changed } from './rows';
import type { SqlWorkflowStore } from './sql-workflow-store';

/** @internal A save that is one guarded update of the instance row. */
interface PendingSave extends Batched<boolean> {
  id: string;
  update(sql: SQL): Promise<{ affectedRows?: number | null; count?: number | null }>;
}

/** Saves per transaction at most. */
const MAX_BATCH = 32;

/**
 * @internal SQLite: saves that only update the instance row, group-committed: several
 * executions' guarded updates run in one IMMEDIATE transaction (one writer at a time), each its
 * own statement, so each knows whether its lease held. A lone save is just its statement. Servers
 * save alone: a group would have to lock several instance rows without waiting (an app
 * transaction may hold two of them), and measured slower than single statements.
 */
export class SaveBatcher extends Batcher<PendingSave> {
  constructor(private readonly store: SqlWorkflowStore) {
    super();
  }

  save(id: string, update: PendingSave['update']): Promise<boolean> {
    return new Promise((resolve, reject) => this.enqueue({ id, update, resolve, reject }));
  }

  protected laneOf(): string {
    return '';
  }

  protected fits(batch: PendingSave[], next: PendingSave): boolean {
    return batch.length < MAX_BATCH && !batch.some((p) => p.id === next.id);
  }

  protected async flush(batch: PendingSave[]): Promise<void> {
    if (batch.length === 1) return batch[0]!.resolve(await this.alone(batch[0]!));

    const saved = await this.store.transaction(async (tx) => {
      const out: boolean[] = [];

      for (const p of batch) out.push(changed(await p.update(tx)) > 0);

      return out;
    });

    batch.forEach((p, i) => p.resolve(saved[i]!));
  }

  private async alone(p: PendingSave): Promise<boolean> {
    return this.store.statement(async (sql) => changed(await p.update(sql)) > 0);
  }
}
