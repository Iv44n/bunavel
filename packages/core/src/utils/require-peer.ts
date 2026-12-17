import type { PeerSpec } from '../interfaces/peer-spec.interface';
import { isModuleNotFound } from './is-module-not-found';
import { missingPeerError } from './missing-peer-error';

/**
 * Loads an optional peer a package needs as soon as it loads, with an error that names the fix.
 * A static import of a missing package fails while the module graph links, before any bunavel
 * code runs, so Bun's "Cannot find package 'mongoose'" would be all the app sees.
 *
 * `load` requires a module of the calling package that imports the peer statically, e.g.
 * `() => require('./mongoose')` for a file holding `export { default } from 'mongoose'`.
 * `require()` of that ES module is synchronous, so the package's API stays as it was; its static
 * import resolves with the `import` conditions, so the app's own imports get the same copy (a
 * peer with a separate CommonJS build too); and `bun build` bundles both literals, keeping the
 * ESM build. What it bundles of the peer is bounded by that module's re-export list, not by
 * what the caller destructures.
 *
 * When `spec.specifier` itself doesn't resolve, throws {@link missingPeerError} with Bun's error
 * as the cause. Any other error is rethrown unchanged.
 */
export function requirePeer<T>(spec: PeerSpec, load: () => T): T {
  try {
    return load();
  } catch (error) {
    if (isModuleNotFound(error, spec.specifier)) throw missingPeerError(spec, error);

    throw error;
  }
}
