import { InjectionToken } from '../di/injection-token';
import type { Token } from '../core.types';

export function tokenName(token: Token): string {
  return token instanceof InjectionToken ? token.toString() : token.name || '<anonymous class>';
}
