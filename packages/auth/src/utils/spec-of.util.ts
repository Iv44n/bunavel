import type { JwtAlgorithm } from '../interfaces/jwt-key.interface';
import { ALGORITHMS, type AlgorithmSpec } from '../jwt.constants';

/** The spec for an algorithm name, or undefined (never an Object.prototype member). @internal */
export function specOf(alg: unknown): AlgorithmSpec | undefined {
  return typeof alg === 'string' && Object.hasOwn(ALGORITHMS, alg)
    ? ALGORITHMS[alg as JwtAlgorithm]
    : undefined;
}
