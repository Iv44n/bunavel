import { inject, ModuleRef } from '@bunavel/core';
import type { Binding } from '@bunavel/core/internal';
import { CommandBus } from './command-bus';
import { BEFORE_DISPATCH, COMMAND_HANDLER, EVENTS_HANDLER, QUERY_HANDLER } from './cqrs.constants';
import type { SagaFn } from './cqrs.types';
import { getHandledTypes } from './decorators/handler-metadata';
import { getSagas } from './decorators/saga.decorator';
import { EventBus } from './event-bus';
import { QueryBus } from './query-bus';
import { classOf, type ProviderRecord } from './utils/class-of.util';
import { refuseWhileBuilding } from './utils/refuse-while-building.util';

/**
 * Finds `@CommandHandler`, `@QueryHandler`, `@EventsHandler` and `@Saga` on the providers
 * of every module and registers them on the buses.
 *
 * Every provider exists before the first onModuleInit hook runs, so this happens in this
 * class's onModuleInit; a dispatch from an earlier onModuleInit hook explores first. A
 * dispatch while providers are still being built (a constructor, a factory) is refused:
 * providers built after it would not be found.
 * Duplicate command or query handlers and broken sagas fail boot here, and keep failing
 * every later dispatch, so a caught error can't leave the app half-registered.
 */
export class CqrsExplorer {
  private readonly moduleRef = inject(ModuleRef);
  private readonly commandBus = inject(CommandBus);
  private readonly queryBus = inject(QueryBus);
  private readonly eventBus = inject(EventBus);
  private explored = false;
  private exploring = false;
  private failure: { error: unknown } | undefined;

  constructor() {
    const ensure = () => {
      refuseWhileBuilding(this.moduleRef);
      this.explore();
    };

    this.commandBus[BEFORE_DISPATCH] = ensure;
    this.queryBus[BEFORE_DISPATCH] = ensure;
    this.eventBus[BEFORE_DISPATCH] = ensure;
  }

  onModuleInit(): void {
    this.explore();
  }

  /**
   * Registers every handler, then starts every saga, once. Sagas start only after every
   * handler is registered and the buses are open, so a saga that dispatches while it
   * starts (an observable emitting inside subscribe()) reaches its command's handler.
   */
  explore(): void {
    // A failure seen by an early dispatch (and maybe swallowed there) is the boot error:
    // running again would trip over the half-done registration and report something else.
    if (this.failure) throw this.failure.error;

    if (this.explored) return;

    if (this.exploring)
      throw new Error(
        'A command, query or event was dispatched while handlers are being registered',
      );

    this.exploring = true;
    let sagas: SagaStart[];

    try {
      sagas = this.registerAll();
    } catch (error) {
      this.fail(error);
      throw error;
    } finally {
      this.exploring = false;
    }

    this.explored = true;
    this.commandBus[BEFORE_DISPATCH] = undefined;
    this.queryBus[BEFORE_DISPATCH] = undefined;
    this.eventBus[BEFORE_DISPATCH] = undefined;

    try {
      for (const { label, fn } of sagas) this.eventBus.addSaga(label, fn);
    } catch (error) {
      this.fail(error);
      throw error;
    }
  }

  /** Boot failed: every later explore() and dispatch rethrows the same error. */
  private fail(error: unknown): void {
    this.failure = { error };

    const rethrow = () => {
      throw error;
    };

    this.commandBus[BEFORE_DISPATCH] = rethrow;
    this.queryBus[BEFORE_DISPATCH] = rethrow;
    this.eventBus[BEFORE_DISPATCH] = rethrow;
  }

  /** Registers every handler; returns the sagas to start (checked, not started yet). */
  private registerAll(): SagaStart[] {
    const sagaStarts: SagaStart[] = [];
    // A class listed in several modules (or under several tokens, or one shared useValue
    // instance) registers once.
    const seenClasses = new Set<Function>();

    for (const mod of this.moduleRef.container.modules) {
      for (const [token, record] of mod.records) {
        const cls = handlerClassOf(token, record);

        if (!cls || seenClasses.has(cls)) continue;

        const commands = getHandledTypes(cls, COMMAND_HANDLER);
        const queries = getHandledTypes(cls, QUERY_HANDLER);
        const events = getHandledTypes(cls, EVENTS_HANDLER);
        const sagas = getSagas(cls);

        if (!commands.length && !queries.length && !events.length && !sagas.length) continue;

        seenClasses.add(cls);
        const binding = mod.binding(token) as Binding<object>;
        const name = cls.name || 'anonymous class';

        if (!binding.scoped) {
          checkMethod(binding.instance, name, commands.length + queries.length, 'execute');
          checkMethod(binding.instance, name, events.length, 'handle');
        }

        const entry = (method: string) => ({
          binding,
          label: `${name}.${method}`,
          module: mod.name,
        });

        for (const type of commands) this.commandBus.registry.register(type, entry('execute'));

        for (const type of queries) this.queryBus.registry.register(type, entry('execute'));

        for (const type of events) this.eventBus.addHandler(type, entry('handle'));

        if (sagas.length) sagaStarts.push(...sagasOf(name, binding, record, sagas));
      }
    }

    return sagaStarts;
  }
}

interface SagaStart {
  label: string;
  fn: SagaFn;
}

/** A class's sagas, checked: the class must be a singleton, each member a function. */
function sagasOf(
  name: string,
  binding: Binding<object>,
  record: ProviderRecord,
  sagas: ReturnType<typeof getSagas>,
): SagaStart[] {
  if (binding.scoped) {
    const reason = record.chain
      ? `request-scoped (it injects ${record.chain.join(' → ')})`
      : 'request-scoped';

    throw new Error(
      `@Saga on ${name}.${String(sagas[0]!.key)}, but ${name} is ${reason}. ` +
        'A saga runs for the life of the app: move it to a class without request-scoped dependencies',
    );
  }

  const instance = binding.instance as Record<string | symbol, unknown>;

  return sagas.map(({ key }) => {
    const fn = instance[key];
    const label = `${name}.${String(key)}`;

    if (typeof fn !== 'function')
      throw new TypeError(`@Saga ${label} must be a function, got ${typeof fn}`);

    const saga: SagaFn = (events) => Reflect.apply(fn, instance, [events]) as ReturnType<SagaFn>;

    return { label, fn: saga };
  });
}

/**
 * The class whose decorators say what a provider handles. A decorated class used as the
 * token wins, so `overrideProvider(Handler).useValue(...)` / `.useClass(Fake)` (or a
 * factory) keeps handling Handler's messages.
 */
function handlerClassOf(token: unknown, record: ProviderRecord): Function | undefined {
  if (typeof record.provider === 'object' && 'useExisting' in record.provider) return undefined;

  if (typeof token === 'function' && isDecorated(token)) return token;

  return classOf(record);
}

function isDecorated(cls: Function): boolean {
  return (
    getHandledTypes(cls, COMMAND_HANDLER).length > 0 ||
    getHandledTypes(cls, QUERY_HANDLER).length > 0 ||
    getHandledTypes(cls, EVENTS_HANDLER).length > 0 ||
    getSagas(cls).length > 0
  );
}

/** A replacement (a mock value, an undecorated class) must still have the method. */
function checkMethod(instance: object, name: string, count: number, method: string): void {
  if (count === 0) return;

  if (typeof (instance as Record<string, unknown>)[method] !== 'function')
    throw new TypeError(
      `${name} is a handler, but the instance provided for it has no ${method}() method ` +
        '(an override or factory must return an object with one)',
    );
}
