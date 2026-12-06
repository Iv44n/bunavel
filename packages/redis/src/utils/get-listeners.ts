import { readMeta } from '@bunavel/core/internal';
import type { ListenerDef } from '../interfaces/listener-def.interface';
import { LISTENERS } from '../redis.constants';

export function getListeners(target: Function): ListenerDef[] {
  return readMeta<ListenerDef[]>(target, LISTENERS) ?? [];
}
