import type { InngestTestEngine } from '@inngest/test';
import type { InngestStepCall } from './interfaces/inngest-step-call.interface';

export interface Recorder {
  byCtx: WeakMap<object, InngestStepCall[]>;
  last: InngestStepCall[];
}
export const recorders = new WeakMap<InngestTestEngine, Recorder>();
