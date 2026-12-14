/**
 * State that survives `bun --hot` reloads. Bun re-evaluates every module on a reload, so module
 * variables and providers start over, but `globalThis` is kept. Each key is initialised once per
 * process and handed back as is on every later reload.
 */
const HOT_STATE = Symbol.for('sample-09-hot-reload.state');

type HotGlobal = typeof globalThis & { [HOT_STATE]?: Map<string, unknown> };

export function hotState<T>(key: string, init: () => T): T {
  const store = ((globalThis as HotGlobal)[HOT_STATE] ??= new Map());

  if (!store.has(key)) store.set(key, init());

  return store.get(key) as T;
}
