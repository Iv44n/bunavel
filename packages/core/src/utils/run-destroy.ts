import type { OnRequestDestroy } from '../interfaces/on-request-destroy.interface';
import { logDestroyError } from './log-destroy-error';

export function runDestroy(list: OnRequestDestroy[], from: number): void | Promise<void> {
  for (let i = from; i >= 0; i--) {
    const instance = list[i]!;
    let out: unknown;

    try {
      out = instance.onRequestDestroy();
    } catch (error) {
      logDestroyError(instance, error);
      continue;
    }

    if (out instanceof Promise) {
      return out.then(
        () => runDestroy(list, i - 1),
        (error: unknown) => {
          logDestroyError(instance, error);

          return runDestroy(list, i - 1);
        },
      );
    }
  }
}
