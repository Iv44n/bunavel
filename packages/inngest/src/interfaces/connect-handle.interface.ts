import type { ConnectionState, WorkerConnection } from 'inngest/connect';

/** @internal What InngestRegistry keeps for a started connection. */
export interface ConnectHandle {
  readonly connection: WorkerConnection | undefined;
  readonly ready: Promise<WorkerConnection>;
  state(): `${ConnectionState}`;
  close(): Promise<void>;
}
