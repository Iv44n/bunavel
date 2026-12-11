import { readMeta } from '@bunavel/core/internal';
import { MESSAGES, PROCESS, PROCESSOR, ROUTES } from '../resilience.constants';

/** Route, @SubscribeMessage and @Process handler names of a class (own and inherited). */
export function handlerKeys(cls: Function): Set<string | symbol> {
  const keys = new Set<string | symbol>();

  for (const sym of [ROUTES, MESSAGES, PROCESS]) {
    for (const d of readMeta<Array<{ key: string | symbol }>>(cls, sym) ?? []) keys.add(d.key);
  }

  if (
    readMeta(cls, PROCESSOR) &&
    typeof (cls.prototype as Record<string, unknown>).process === 'function'
  )
    keys.add('process');

  return keys;
}
