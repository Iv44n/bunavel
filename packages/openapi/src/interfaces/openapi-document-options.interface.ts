import type { SchemaConverter } from '../openapi.types';
import type {
  ComponentsObject,
  InfoObject,
  PathItemObject,
  SecurityRequirementObject,
  SecuritySchemeObject,
  ServerObject,
  TagObject,
} from './open-api-spec.interface';

export interface OpenApiDocumentOptions {
  /** Default title 'API', version '1.0.0'. */
  info?: Partial<InfoObject>;
  servers?: ServerObject[];
  /** Descriptions for tags; tags used by routes but not listed here are appended. */
  tags?: TagObject[];
  externalDocs?: { url: string; description?: string };
  /** e.g. `{ bearer: { type: 'http', scheme: 'bearer' } }`. */
  securitySchemes?: Record<string, SecuritySchemeObject>;
  /**
   * The requirement for routes behind a guard (global, controller or route), unless the route
   * is `@Public()` or declares its own with @ApiSecurity()/@ApiBearerAuth(). Routes without
   * guards are documented as open.
   */
  security?: SecurityRequirementObject[];
  /** Merged into the generated components (your schemas keep their names). */
  components?: ComponentsObject;
  /**
   * Extra path items, merged over the generated ones. Mounts (`app.mount()`, `@Mount()`) and
   * static files aren't documented otherwise: their routes are opaque to bunavel.
   */
  paths?: Record<string, PathItemObject>;
  /** For schema libraries without Standard JSON Schema support (see the README). */
  schemaConverter?: SchemaConverter;
  /** Passed to `~standard.jsonSchema.input/output()` as `libraryOptions`. */
  libraryOptions?: Record<string, unknown>;
  /**
   * Document one API version (app.enableVersioning()): routes of other versions are left
   * out; unversioned and VERSION_NEUTRAL routes stay. Without it every version is listed:
   * URI versions at their own paths, while header, media-type and custom versions, which
   * share a path, keep the first route per method and path.
   */
  version?: string;
  /**
   * Default: `${controller}_${handler}`, plus `_v${version}` on versioned routes with every
   * character but letters, digits and `_` turned into `_` (`find_v1_1`), so SDK generators
   * can use it as a name. `version` is undefined for unversioned routes. Must be unique.
   */
  operationIdFactory?: (
    controller: string,
    handler: string,
    method: string,
    version: string | undefined,
  ) => string;
  /**
   * Default true: document the errors bunavel itself produces: 400 for routes that validate,
   * 403 for routes behind guards, 401 for routes with a security requirement.
   */
  errorResponses?: boolean;
}
