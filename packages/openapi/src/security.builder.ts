import type { RouteDefinition } from '@bunavel/http';
import type { OpenApiEntry } from './interfaces/openapi-meta.interface';
import type { OpenApiDocumentOptions } from './interfaces/openapi-document-options.interface';
import type {
  ReferenceObject,
  SecurityRequirementObject,
  SecuritySchemeObject,
} from './interfaces/open-api-spec.interface';
import { isPublic } from './utils/is-public.util';
import { warn } from './utils/warn.util';

/** Security requirements per operation, and the security schemes they use. */
export class SecurityBuilder {
  readonly securitySchemes: Record<string, SecuritySchemeObject | ReferenceObject>;
  private readonly usedSchemes = new Set<string>();
  private readonly bearerNames = new Set<string>();

  constructor(private readonly options: OpenApiDocumentOptions) {
    this.securitySchemes = {
      ...options.components?.securitySchemes,
      ...options.securitySchemes,
    };
  }

  /** Define the schemes the document uses: @ApiBearerAuth() names automatically, others warn. */
  defineUsedSchemes(): void {
    for (const name of this.usedSchemes) {
      if (this.securitySchemes[name]) continue;

      if (this.bearerNames.has(name))
        this.securitySchemes[name] = { type: 'http', scheme: 'bearer' };
      else warn(`security scheme '${name}' is used but not defined in securitySchemes`);
    }
  }

  /**
   * Requirements for a route: declared, else the default for guarded routes. A @Public()
   * route keeps only requirements declared on the method itself (a controller-wide
   * @ApiBearerAuth() doesn't make its public routes look secured).
   */
  security(route: RouteDefinition, meta: OpenApiEntry[]): SecurityRequirementObject[] | undefined {
    const open = isPublic(route);
    const declared = meta.flatMap((m) =>
      m.kind === 'security' && !(open && m.key === undefined) ? [m] : [],
    );
    const seen = new Set<string>();
    const unique = declared.filter((m) => {
      const key = JSON.stringify(m.value);

      return seen.has(key) ? false : (seen.add(key), true);
    });
    let result: SecurityRequirementObject[] | undefined;

    if (unique.length) result = unique.map((m) => m.value);
    else if (this.options.security?.length && route.guards.length > 0 && !open) {
      result = this.options.security;
    }

    for (const req of result ?? []) for (const name of Object.keys(req)) this.usedSchemes.add(name);

    // @ApiBearerAuth() names can be defined automatically.
    for (const m of unique)
      if (m.bearer) for (const n of Object.keys(m.value)) this.bearerNames.add(n);

    return result;
  }
}
