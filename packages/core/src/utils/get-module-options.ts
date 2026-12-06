import { MODULE } from '../core.constants';
import type { Class } from '../core.types';
import type { ModuleOptions } from '../interfaces/module-options.interface';
import { readMeta } from './read-meta';

export function getModuleOptions(target: Class): ModuleOptions | undefined {
  return readMeta<ModuleOptions>(target, MODULE);
}
