import { type Class, type ModuleRef, RequestScopeRequiredError } from '@bunavel/core';
import type {
  PreRequestHook,
  PreRequestHookFn,
  PreRequestHookHandler,
} from '../interfaces/pre-request-hook.interface';

/** A class (not a plain or arrow function): `handle` may be a prototype method or a field. */
const isClass = (hook: unknown): hook is Class<PreRequestHookHandler> =>
  typeof hook === 'function' && /^class[\s{]/.test(Function.prototype.toString.call(hook));

/** The module that provides `cls`: the root's view first, else any module that lists it. */
function providerOf(root: ModuleRef, cls: Class): ModuleRef | undefined {
  if (root.find(cls)) return root;

  return root.container.modules.find((m) => m.records.has(cls));
}

function instanceOf(root: ModuleRef, cls: Class<PreRequestHookHandler>): PreRequestHookHandler {
  const host = providerOf(root, cls);

  if (!host)
    throw new Error(
      `Pre-request hook ${cls.name} is not a provider of any module: add it to the providers of the module whose services it injects`,
    );

  let instance: PreRequestHookHandler;

  try {
    instance = host.get(cls)!;
  } catch (error) {
    if (!(error instanceof RequestScopeRequiredError)) throw error;

    throw new Error(
      `Pre-request hook ${cls.name} can't be request-scoped: it runs before any message's scope exists. ` +
        'Read what a message needs from its context instead',
      { cause: error },
    );
  }

  if (typeof instance?.handle !== 'function')
    throw new TypeError(`Pre-request hook ${cls.name} has no handle(ctx, next) method`);

  return instance;
}

/** Each hook as a function: classes are the providers their modules built. */
export function resolvePreRequestHooks(
  root: ModuleRef,
  hooks: readonly PreRequestHook[],
): PreRequestHookFn[] {
  return hooks.map((hook, i) => {
    if (isClass(hook)) {
      const instance = instanceOf(root, hook);

      return (ctx, next) => instance.handle(ctx, next);
    }

    if (typeof hook === 'function') return hook as PreRequestHookFn;

    if (hook !== null && typeof hook === 'object' && typeof hook.handle === 'function')
      return (ctx, next) => hook.handle(ctx, next);

    throw new TypeError(
      `Pre-request hook #${i + 1} must be a function, a class with handle(), or an object with handle()`,
    );
  });
}
