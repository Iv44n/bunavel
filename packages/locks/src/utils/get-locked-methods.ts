import type { MethodDef } from '../interfaces/method-plan.interface';
import { LOCKED } from '../locks.constants';

/** @internal Methods with @OnOneInstance/@WithoutOverlapping on a class (inherited too). */
export function getLockedMethods(target: Function): MethodDef[] {
  const meta = target[Symbol.metadata];

  return (meta?.[LOCKED] as MethodDef[] | undefined) ?? [];
}
