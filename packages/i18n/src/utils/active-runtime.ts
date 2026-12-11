import { currentCall } from '@bunavel/core';
import { appOfCall } from '@bunavel/http/internal';
import type { I18nRuntime } from '../i18n-runtime';

// Each app's runtime, by the app's container, for the free functions (t(), i18n(ctx)): inside
// a call they use the call's app; outside one, the newest app that registered I18nModule.
const byApp = new WeakMap<object, I18nRuntime>();
const newest: I18nRuntime[] = [];

/** @internal */
export function activate(app: object, runtime: I18nRuntime): void {
  byApp.set(app, runtime);
  newest.push(runtime);
}

/** @internal */
export function deactivate(app: object, runtime: I18nRuntime): void {
  if (byApp.get(app) === runtime) byApp.delete(app);

  const at = newest.lastIndexOf(runtime);

  if (at !== -1) newest.splice(at, 1);
}

/**
 * @internal The runtime of the app `call` (default: the current call) belongs to, else the
 * newest app's; throws when no app registered I18nModule.
 */
export function runtimeFor(call: object | undefined = currentCall()): I18nRuntime {
  const app = call === undefined ? undefined : appOfCall(call);
  const runtime = (app && byApp.get(app)) || newest.at(-1);

  if (!runtime) throw new Error('i18n: I18nModule is not registered (or its app was closed)');

  return runtime;
}
