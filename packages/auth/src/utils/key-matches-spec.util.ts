import type { AlgorithmSpec } from '../jwt.constants';

type KeyAlgorithmShape = { name: string; hash?: { name: string }; namedCurve?: string };

/** Whether a CryptoKey was made for the spec's algorithm (name, hash and curve). @internal */
export function keyMatchesSpec(key: CryptoKey, spec: AlgorithmSpec): boolean {
  const have = key.algorithm as KeyAlgorithmShape;
  const want = spec.importParams as { name: string; hash?: string; namedCurve?: string };

  if (have.name !== want.name) return false;

  if (want.hash !== undefined && have.hash?.name !== want.hash) return false;

  return want.namedCurve === undefined || have.namedCurve === want.namedCurve;
}
