import type { OnRequestDestroy } from '../interfaces/on-request-destroy.interface';
import { isThenable } from './is-thenable';
import { logDestroyError } from './log-destroy-error';

export function runDestroy(list: OnRequestDestroy[], from: number): void | Promise<void> {
  for (let i = from; i >= 0; i--) {
    const instance = list[i]!;
    let pending: Promise<unknown> | undefined;

    try {
      const out: unknown = instance.onRequestDestroy();

      // Any thenable is awaited (a lazy one runs) before the next hook. Checked in the try: a
      // then getter that throws is the hook's error too.
      if (isThenable(out)) pending = Promise.resolve(out);
    } catch (error) {
      logDestroyError(instance, error);
      continue;
    }

    if (pending !== undefined) {
      return pending.then(
        () => runDestroy(list, i - 1),
        (error: unknown) => {
          logDestroyError(instance, error);

          return runDestroy(list, i - 1);
        },
      );
    }
  }
}
