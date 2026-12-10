import type { VERSION_NEUTRAL } from '../routing.constants';

/** One version ('2'), several (['1', '2']) or VERSION_NEUTRAL. */
export type VersionValue =
  | string
  | typeof VERSION_NEUTRAL
  | ReadonlyArray<string | typeof VERSION_NEUTRAL>;

interface VersioningBase {
  /**
   * The version of routes that name none (no @Version(), no `@Controller({ version })`).
   * Under header, media-type and custom versioning it also serves requests that name no
   * version. Without it those routes are unversioned: they answer like VERSION_NEUTRAL.
   */
  defaultVersion?: VersionValue;
}

/** `/v2/users`: each version is its own static route, so routing it costs nothing per request. */
export interface UriVersioningOptions extends VersioningBase {
  type: 'uri';
  /** The text before the version in its segment: 'v' (default) gives `/v2`; `false` gives `/2`. */
  prefix?: string | false;
}

/** `X-API-Version: 2`. */
export interface HeaderVersioningOptions extends VersioningBase {
  type: 'header';
  /** The request header that names the version, e.g. 'X-API-Version'. */
  header: string;
}

/** `Accept: application/json;v=2`. */
export interface MediaTypeVersioningOptions extends VersioningBase {
  type: 'media-type';
  /** The Accept parameter that names the version, including '=': 'v=' by default. */
  key?: string;
}

/** Any rule: the extractor reads the version (or a list, preferred first) from the request. */
export interface CustomVersioningOptions extends VersioningBase {
  type: 'custom';
  /**
   * The request's version, or a list of acceptable versions with the preferred (highest)
   * first: the first one with a handler on the path wins. undefined: the request names none.
   */
  extractor: (request: Request) => string | readonly string[] | undefined;
}

export type VersioningOptions =
  | UriVersioningOptions
  | HeaderVersioningOptions
  | MediaTypeVersioningOptions
  | CustomVersioningOptions;
