import { inject } from '@bunavel/core';
import { Mount, type Mountable } from '@bunavel/http';
import { JwtService } from './jwt.service';

/**
 * Serves the service's public keys at `jwksPath` (GET and HEAD only), for the services that
 * verify its tokens. Disabled when no `jwksPath` is configured.
 */
@Mount()
export class JwksMount implements Mountable {
  private readonly jwt = inject(JwtService);
  readonly exact = true;

  get path(): string | null {
    return this.jwt.jwksPath ?? null;
  }

  async fetch(req: Request): Promise<Response> {
    if (req.method !== 'GET' && req.method !== 'HEAD')
      return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });

    const body = JSON.stringify(await this.jwt.jwks());

    return new Response(req.method === 'HEAD' ? null : body, {
      headers: {
        'content-type': 'application/jwk-set+json',
        // Verifiers cache the set; a rotated-in key is announced before it signs anything.
        'cache-control': 'public, max-age=300',
      },
    });
  }
}
