import type { Class } from '@bunavel/core';
import { getControllerVersion, getRouteVersion } from '../decorators/version.decorator';
import type { VersioningOptions } from '../interfaces/versioning-options.interface';
import { DEFAULT_URI_PREFIX, VERSION_NEUTRAL } from '../routing.constants';
import { versionList } from './check-version';

/**
 * The versions one route answers: the method's @Version(), else the controller's, else
 * defaultVersion. `undefined` in the list stands for unversioned or VERSION_NEUTRAL (no URI
 * segment; under the other types, any version nothing else claims). Without versioning
 * enabled, a declared version fails the boot rather than being ignored.
 */
export function routeVersions(
  controller: Class,
  key: string | symbol,
  versioning: VersioningOptions | undefined,
): Array<string | undefined> {
  const declared = getRouteVersion(controller, key) ?? getControllerVersion(controller);

  if (!versioning) {
    if (declared !== undefined) {
      throw new Error(
        `${controller.name}.${String(key)} declares a version, but versioning is off: ` +
          "call app.enableVersioning({ type: 'uri' }) (or 'header', 'media-type', 'custom') before listen(), init() or handle()",
      );
    }

    return [undefined];
  }

  const value = declared ?? versioning.defaultVersion;

  if (value === undefined) return [undefined];

  return [...new Set(versionList(value).map((v) => (v === VERSION_NEUTRAL ? undefined : v)))];
}

/** The versions requests naming none are served as (defaultVersion, without VERSION_NEUTRAL). */
export function defaultRequestVersions(versioning: VersioningOptions): string[] {
  if (versioning.defaultVersion === undefined) return [];

  return versionList(versioning.defaultVersion).filter((v): v is string => v !== VERSION_NEUTRAL);
}

/** The URI segment of a version ('2' → 'v2'), or '' for an unversioned route. */
export function uriSegment(versioning: VersioningOptions, version: string | undefined): string {
  if (versioning.type !== 'uri' || version === undefined) return '';

  const prefix = versioning.prefix === false ? '' : (versioning.prefix ?? DEFAULT_URI_PREFIX);

  return `${prefix}${version}`;
}
