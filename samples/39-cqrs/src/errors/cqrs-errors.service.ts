import { Injectable, inject, type OnModuleInit } from 'bunavel';
import { UnhandledExceptionBus, type UnhandledExceptionInfo } from 'bunavel/cqrs';

/** How many reports are kept in memory; older ones are dropped. */
const KEEP = 100;

/**
 * Nobody awaits event handlers or saga commands, so their errors go to the UnhandledExceptionBus.
 * This logs each one and keeps the last 100 (a real app would send them to its error tracker).
 */
@Injectable()
export class CqrsErrors implements OnModuleInit {
  private readonly bus = inject(UnhandledExceptionBus);
  readonly reported: UnhandledExceptionInfo[] = [];

  onModuleInit() {
    this.bus.subscribe((info) => {
      this.reported.push(info);

      if (this.reported.length > KEEP) this.reported.shift();

      console.error(`${info.source} ${info.handler} failed`, info.exception);
    });
  }
}
