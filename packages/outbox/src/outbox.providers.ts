import type { Provider, Token } from '@bunavel/core';
import { OutboxStore } from './dialects/outbox-store';
import type { ResolvedOutboxOptions } from './interfaces/resolved-outbox-options.interface';
import { OUTBOX_OPTIONS } from './outbox.constants';
import { OutboxExplorer } from './outbox.explorer';
import { Outbox } from './outbox.service';
import { OutboxDeadLetters } from './outbox-dead-letters.service';
import { OutboxInbox } from './outbox-inbox.service';
import { OutboxRelay } from './relay/outbox.relay';

/** What every app gets from OutboxModule (`inject()` them anywhere: the module is global). */
export const OUTBOX_EXPORTS = [
  Outbox,
  OutboxInbox,
  OutboxRelay,
  OutboxDeadLetters,
  OutboxStore,
  OUTBOX_OPTIONS,
] as const;

export function outboxProviders(factory: {
  useFactory: (...deps: never[]) => ResolvedOutboxOptions | Promise<ResolvedOutboxOptions>;
  inject?: Token[];
}): Provider[] {
  return [
    { provide: OUTBOX_OPTIONS, ...factory },
    OutboxStore,
    OutboxExplorer,
    OutboxInbox,
    OutboxDeadLetters,
    OutboxRelay,
    Outbox,
  ];
}
