import { ownList, readMeta } from '@bunavel/core/internal';
import { SCHEDULED } from '../schedule.constants';
import type { NoArgMethod, ScheduledDef, WithoutKey } from '../schedule.types';

export function scheduled(def: WithoutKey<ScheduledDef>) {
  return <This>(
    _value: NoArgMethod<This>,
    ctx: ClassMethodDecoratorContext<This, NoArgMethod<This>>,
  ) => {
    ownList<ScheduledDef>(ctx.metadata, SCHEDULED).push({ ...def, key: ctx.name });
  };
}

export function getScheduled(target: Function): ScheduledDef[] {
  return readMeta<ScheduledDef[]>(target, SCHEDULED) ?? [];
}
