import { AFTER_SHUTDOWN_HOOK } from '../core.constants';
import type { Class } from '../core.types';
import { RequestScopeRequiredError } from '../errors/request-scope-required.error';
import type { LazyModuleHost, LoadJob } from '../interfaces/lazy-module.interface';
import type { DynamicModule } from '../interfaces/module-options.interface';
import type { ModuleRef } from './module-ref';

const TEARDOWN_HOOKS = [
  'onModuleDestroy',
  'beforeApplicationShutdown',
  'onApplicationShutdown',
  AFTER_SHUTDOWN_HOOK,
];

/** Which loads (running or done) use each module: a failed load keeps what another uses. */
export type ModuleUsers = Map<ModuleRef, Set<LoadJob>>;

export function nameOf(entry: Class | DynamicModule): string {
  return ('module' in entry ? entry.module : entry).name;
}

/** Every module `root` reaches through its imports and re-exports. */
function closure(root: ModuleRef): Set<ModuleRef> {
  const seen = new Set<ModuleRef>();

  const walk = (m: ModuleRef) => {
    if (seen.has(m)) return;

    seen.add(m);

    for (const i of m.imports) walk(i);

    for (const e of m.exportedModules) walk(e);
  };

  walk(root);

  return seen;
}

/** `job` uses `ref` and what it imports: a failed load around it won't drop them. */
export function use(users: ModuleUsers, job: LoadJob, ref: ModuleRef): void {
  for (const m of closure(ref)) {
    let set = users.get(m);

    if (!set) users.set(m, (set = new Set()));

    set.add(job);
  }
}

/**
 * Scan, build and initialize what `job` loads. Hooks run only on instances it tracked first
 * (an alias of an app singleton, or a useValue holding one, isn't its own), in the order
 * they were built: dependencies first, so imports initialize before their importers.
 */
export async function buildLoad(
  host: LazyModuleHost,
  job: LoadJob,
  users: ModuleUsers,
): Promise<ModuleRef> {
  const ref = await host.scanLazy(job.entry, job.created);

  use(users, job, ref);
  refuseControllers(job);
  // Imports before importers (the container's module order), as boot builds them.
  const created = new Set(job.created);
  const ordered = host.modules.filter((m) => created.has(m));

  await host.initModules(ordered);

  for (const m of ordered) moduleInstance(m);

  // Hooks may build more (a transient fetched in onModuleInit): those catch up, each hook
  // still running once per instance, and onApplicationBootstrap only reaching instances
  // whose onModuleInit has run. Bounded, so hooks that keep building can't spin forever.
  for (let rounds = 0; rounds < MAX_HOOK_ROUNDS; rounds++) {
    for (let seen = -1, i = 0; seen !== job.tracked.length && i < MAX_HOOK_ROUNDS; i++) {
      seen = job.tracked.length;
      await host.runHook('onModuleInit', undefined, { only: new Set(job.tracked) });
    }

    const inited = job.tracked.length;
    const only = new Set(job.tracked.slice(0, inited));

    await host.runHook('onApplicationBootstrap', undefined, { only });

    if (job.tracked.length === inited) break;
  }

  return ref;
}

/**
 * A failed load: what it alone built shuts down (what initialized) and is dropped. A module
 * another load uses (one that succeeded, or is still running) stays, with what it holds.
 * Returns the modules dropped.
 */
/** Catch-up passes over instances built by hooks (boot does one). */
const MAX_HOOK_ROUNDS = 8;

export async function undoLoad(
  host: LazyModuleHost,
  job: LoadJob,
  users: ModuleUsers,
): Promise<Set<ModuleRef>> {
  for (const set of users.values()) set.delete(job);

  const dropped = new Set(job.created.filter((m) => !users.get(m)?.size));

  for (const m of dropped) users.delete(m);

  const kept = job.created.length > dropped.size;
  const ofDropped = new Set<unknown>();

  for (const m of dropped) for (const instance of m.instances()) ofDropped.add(instance);

  // Only what it tracked first; with a module kept, transients it built may be in use there.
  const instances = new Set(job.tracked.filter((i) => !kept || ofDropped.has(i)));

  for (const hook of TEARDOWN_HOOKS)
    await host
      .runHook(hook, undefined, {
        reverse: true,
        isolate: true,
        after: 'onModuleInit',
        only: instances,
      })
      .catch(() => {});

  host.forget(dropped, instances);

  // What another load keeps (a module a hook's nested load returned) goes on to the phases
  // this load didn't reach, as that load would have run them (each hook runs once).
  if (kept) {
    const stays = new Set<unknown>();

    for (const m of job.created)
      if (!dropped.has(m)) for (const i of m.instances()) if (job.tracked.includes(i)) stays.add(i);

    await host.runHook('onModuleInit', undefined, { only: stays, isolate: true });
    await host.runHook('onApplicationBootstrap', undefined, { only: stays, isolate: true });
  }

  return dropped;
}

function refuseControllers(job: LoadJob): void {
  const withControllers = job.created.filter((m) => m.controllers.length > 0);

  if (withControllers.length === 0) return;

  const list = withControllers
    .map((m) => `${m.name} (${m.controllers.map((c) => c.name).join(', ')})`)
    .join(', ');

  throw new Error(
    `LazyModuleLoader.load(${job.name}): ${list} declare${withControllers.length === 1 ? 's' : ''} controllers. ` +
      'A lazily loaded module can only add providers: routes are compiled into Bun.serve when the app starts listening. ' +
      'Import the module at boot, or move its controllers to a module that is',
  );
}

/** The module class itself, built once and given lifecycle hooks, as boot does. */
function moduleInstance(m: ModuleRef): void {
  try {
    m.instantiate(m.type);
  } catch (error) {
    if (!(error instanceof RequestScopeRequiredError)) throw error;

    throw new Error(
      `Module ${m.name} can't be request-scoped (it injects ${error.chain.slice(1).join(' → ') || 'something request-scoped'}): it is built once`,
      { cause: error },
    );
  }
}

export function shuttingDown(entry: Class | DynamicModule): Error {
  return new Error(`LazyModuleLoader.load(${nameOf(entry)}): the application is shutting down`);
}

export function cycle(job: LoadJob, path: LoadJob[]): Error {
  return new Error(
    `LazyModuleLoader.load(${job.name}): circular lazy load ${path.map((j) => j.name).join(' → ')}. ` +
      "A module loaded from another module's hook must not, in turn, load it",
  );
}

/** What `from` waits for: the loads it awaits, or (queued) those ahead of it and running. */
export function waitsOf(from: LoadJob): LoadJob[] {
  if (from.state !== 'queued' || !from.queue) return [...from.awaiting];

  const { pending, current } = from.queue;
  const ahead = pending.slice(0, pending.indexOf(from));

  return current ? [current, ...ahead] : ahead;
}
