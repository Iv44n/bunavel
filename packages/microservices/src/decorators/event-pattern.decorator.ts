import type { Pattern } from '../interfaces/packet.interface';
import type { PatternOptions } from '../interfaces/pattern-handler.interface';
import { patternDecorator } from './pattern.util';

/**
 * A fire-and-forget handler (Nest's `@EventPattern`). Several handlers may share a pattern;
 * each runs. Nothing is sent back: a failure is logged.
 *
 *   @EventPattern('user.created')
 *   onUserCreated(user: User) {}
 */
export function EventPattern(pattern: Pattern | readonly Pattern[], options?: PatternOptions) {
  return patternDecorator('EventPattern', 'event', pattern, options);
}
