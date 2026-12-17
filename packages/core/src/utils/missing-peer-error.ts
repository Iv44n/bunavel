import type { PeerSpec } from '../interfaces/peer-spec.interface';

/** `@scope/name` or `name` out of a specifier with a subpath. */
const packageOf = (specifier: string): string =>
  specifier
    .split('/')
    .slice(0, specifier.startsWith('@') ? 2 : 1)
    .join('/');

/** The error for a missing peer: `bunavel/mongoose needs mongoose: bun add mongoose`. */
export function missingPeerError(spec: PeerSpec, cause?: unknown): Error {
  const install = spec.install ?? [packageOf(spec.specifier)];
  const command = `bun add ${spec.dev ? '-d ' : ''}${install.join(' ')}`;

  return new Error(`${spec.feature} needs ${install.join(' and ')}: ${command}`, { cause });
}
