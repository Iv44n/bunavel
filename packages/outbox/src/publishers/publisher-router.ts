import type { Token } from '@bunavel/core';
import { OutboxNoHandlerError } from '../errors';
import type { OutboxMessage } from '../interfaces/outbox-message.interface';
import type {
  OutboxPublisher,
  OutboxPublisherFactory,
  OutboxPublisherInput,
} from '../interfaces/outbox-publisher.interface';
import { LOCAL_PUBLISHER } from '../outbox.constants';
import type { OutboxExplorer } from '../outbox.explorer';

export function isPublisherFactory(value: unknown): value is OutboxPublisherFactory {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as OutboxPublisherFactory).create === 'function' &&
    typeof (value as OutboxPublisherFactory).kind === 'string'
  );
}

export function isPublisherInput(value: unknown): value is OutboxPublisherInput {
  return (
    typeof value === 'function' ||
    isPublisherFactory(value) ||
    (typeof value === 'object' &&
      value !== null &&
      typeof (value as OutboxPublisher).publish === 'function')
  );
}

/** Picks the publisher of each message: `route`, else `local` for handled topics, else the only one. */
export class PublisherRouter {
  private readonly publishers = new Map<string, OutboxPublisher>();
  private ready: Promise<void> | undefined;

  constructor(
    private readonly inputs: Readonly<Record<string, OutboxPublisherInput>>,
    private readonly route: ((message: OutboxMessage) => string | undefined) | undefined,
    local: OutboxPublisher,
    private readonly explorer: OutboxExplorer,
  ) {
    this.publishers.set(LOCAL_PUBLISHER, local);
  }

  /** Build the factories (importing their peer packages). Once; a failure can be retried. */
  init(resolve: <T>(token: Token<T>) => T | undefined): Promise<void> {
    return (this.ready ??= this.build(resolve).catch((error: unknown) => {
      this.ready = undefined;
      throw error;
    }));
  }

  private async build(resolve: <T>(token: Token<T>) => T | undefined): Promise<void> {
    for (const [name, input] of Object.entries(this.inputs)) {
      let publisher: OutboxPublisher;

      if (typeof input === 'function') publisher = { publish: input };
      else if (isPublisherFactory(input)) {
        try {
          publisher = await input.create(resolve);
        } catch (error) {
          throw new Error(
            `OutboxModule: publisher "${name}" (${input.kind}): ${(error as Error)?.message}`,
            { cause: error },
          );
        }
      } else publisher = input;

      this.publishers.set(name, publisher);
    }
  }

  /** The publisher name and instance for a message; throws OutboxNoHandlerError if none. */
  pick(message: OutboxMessage): { name: string; publisher: OutboxPublisher } {
    const name = this.route ? this.route(message) : this.defaultRoute(message);

    if (name === undefined)
      throw new OutboxNoHandlerError(
        message.topic,
        this.route
          ? 'route() returned no publisher'
          : 'no @OnOutboxMessage handler in this process, and no single publisher to fall back to (set route)',
      );

    const publisher = this.publishers.get(name);

    if (!publisher)
      throw new OutboxNoHandlerError(
        message.topic,
        `route() chose "${name}", which isn't a publisher`,
      );

    return { name, publisher };
  }

  private defaultRoute(message: OutboxMessage): string | undefined {
    if (this.explorer.has(message.topic)) return LOCAL_PUBLISHER;

    const names = Object.keys(this.inputs);

    return names.length === 1 ? names[0] : undefined;
  }
}
