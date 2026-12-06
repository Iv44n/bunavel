import type { Token } from '../core.types';
import type { Provider } from '../interfaces/provider.interface';

export function providerToken(p: Provider): Token {
  return typeof p === 'function' ? p : p.provide;
}
