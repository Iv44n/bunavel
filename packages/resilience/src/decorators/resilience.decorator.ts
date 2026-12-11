import type { ResilienceDecorator } from '../interfaces/resilience-decorator.interface';
import { decorator } from './resilience.wrapper';

/** Apply a preset from `ResilienceModule.forRoot({ presets })`; decorators on the method win per stage. */
export function Resilience(preset: string): ResilienceDecorator {
  if (typeof preset !== 'string' || preset === '')
    throw new TypeError('@Resilience: preset name must be a non-empty string');

  return decorator('preset', preset);
}
