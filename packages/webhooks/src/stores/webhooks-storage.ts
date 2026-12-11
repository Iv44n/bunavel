import type { SQL } from 'bun';
import { inject } from '@bunavel/core';
import { OutboxStore } from '@bunavel/outbox';
import { SqlModule } from '@bunavel/sql';
import { WebhooksConfigError } from '../errors';
import type { WebhookStore } from '../interfaces/store.interface';
import { WEBHOOKS_OPTIONS } from '../webhooks.constants';
import { MemoryWebhookStore } from './memory.store';
import { SqlWebhookStore } from './sql/sql.store';

/**
 * Holds the store the module was configured with (`inject(WebhooksStorage).store`), and
 * migrates or checks it at boot. The SQL store's client is `store.sql`, else SqlModule's
 * connection (`store.connection` names one), else the outbox's.
 */
export class WebhooksStorage {
  private readonly options = inject(WEBHOOKS_OPTIONS);
  readonly store: WebhookStore = this.build();

  private build(): WebhookStore {
    const s = this.options.store;

    if (s.kind === 'memory') return new MemoryWebhookStore();

    if (s.kind === 'custom') return s.store;

    const { sql, connection, prefix, migrate } = s.options;

    return new SqlWebhookStore(this.client(sql, connection), { prefix, migrate });
  }

  private client(explicit: SQL | undefined, connection: string | undefined): SQL {
    if (explicit) return explicit;

    const fromModule = inject(SqlModule.token(connection), { optional: true });

    if (fromModule) return fromModule;

    if (connection !== undefined)
      throw new WebhooksConfigError(
        `WebhooksModule: no SqlModule connection named "${connection}"; register it with SqlModule.forRoot({ name: '${connection}', ... })`,
      );

    const outbox = inject(OutboxStore, { optional: true });

    if (outbox) return outbox.sql;

    throw new WebhooksConfigError(
      'WebhooksModule: store: {} needs a Bun SQL client: pass store.sql, register SqlModule, or register OutboxModule',
    );
  }

  async onModuleInit(): Promise<void> {
    await this.store.init?.();
  }
}
