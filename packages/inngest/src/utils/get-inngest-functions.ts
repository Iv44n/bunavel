import { readMeta } from '@bunavel/core/internal';
import type { InngestFunctionDef } from '../interfaces/inngest-function-def.interface';
import { FUNCTIONS } from '../inngest.constants';

export function getInngestFunctions(target: Function): InngestFunctionDef[] {
  return readMeta<InngestFunctionDef[]>(target, FUNCTIONS) ?? [];
}
