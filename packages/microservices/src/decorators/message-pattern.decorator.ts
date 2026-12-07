import type { Pattern } from '../interfaces/packet.interface';
import type { PatternOptions } from '../interfaces/pattern-handler.interface';
import { patternDecorator } from './pattern.util';

/**
 * A request–response handler (Nest's `@MessagePattern`). The method gets
 * `(data, transportContext, rpcContext)`; what it returns (a value, a Promise, or an async
 * iterable to stream several replies) is sent back. Works on controllers and singleton
 * providers.
 *
 *   @MessagePattern({ cmd: 'sum' }, { schema: z.array(z.number()) })
 *   sum(numbers: number[], ctx: TcpContext) { return numbers.reduce((a, b) => a + b, 0); }
 */
export function MessagePattern(pattern: Pattern | readonly Pattern[], options?: PatternOptions) {
  return patternDecorator('MessagePattern', 'message', pattern, options);
}
