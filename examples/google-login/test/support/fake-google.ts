/**
 * A stand-in for Google in tests: an RSA key pair, its public half served as a JWKS by a local
 * Bun.serve, and ID tokens signed with the private half. Nothing reaches the real Google.
 */
export const CLIENT_ID = 'test-client.apps.googleusercontent.com';

const algorithm = {
  name: 'RSASSA-PKCS1-v1_5',
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: 'SHA-256',
};

interface SigningKey {
  kid: string;
  privateKey: CryptoKey;
  jwk: { n?: string; e?: string };
}

export interface FakeGoogle {
  jwksUrl: string;
  /** Requests the JWKS endpoint has answered. */
  jwksRequests: () => number;
  /** An ID token with sensible claims, overridden by `claims`; `kid` changes only the header. */
  idToken: (claims?: Record<string, unknown>, options?: { kid?: string }) => Promise<string>;
  /** Google rotates: a new key signs, and the JWKS lists only it. */
  rotate: () => Promise<void>;
  /** The JWKS answers 503 while true. */
  setDown: (down: boolean) => void;
  stop: () => Promise<void>;
}

let keys = 0;

async function newKey(): Promise<SigningKey> {
  const { publicKey, privateKey } = (await crypto.subtle.generateKey(algorithm, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;

  return {
    kid: `test-key-${++keys}`,
    privateKey,
    jwk: await crypto.subtle.exportKey('jwk', publicKey),
  };
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

export async function startFakeGoogle(): Promise<FakeGoogle> {
  let key = await newKey();
  let requests = 0;
  let down = false;
  const server = Bun.serve({
    port: 0,
    fetch() {
      requests++;

      if (down) return new Response('unavailable', { status: 503 });

      const { kid, jwk } = key;

      return Response.json(
        { keys: [{ kid, kty: 'RSA', alg: 'RS256', use: 'sig', n: jwk.n, e: jwk.e }] },
        { headers: { 'cache-control': 'public, max-age=3600' } },
      );
    },
  });

  return {
    jwksUrl: server.url.href,
    jwksRequests: () => requests,
    async idToken(claims = {}, options = {}) {
      const now = Math.floor(Date.now() / 1000);
      const header = encode({ alg: 'RS256', kid: options.kid ?? key.kid, typ: 'JWT' });
      const payload = encode({
        iss: 'https://accounts.google.com',
        aud: CLIENT_ID,
        sub: '1000001',
        email: 'ada@gmail.com',
        email_verified: true,
        name: 'Ada Lovelace',
        iat: now,
        exp: now + 3600,
        ...claims,
      });
      const signature = await crypto.subtle.sign(
        'RSASSA-PKCS1-v1_5',
        key.privateKey,
        new TextEncoder().encode(`${header}.${payload}`),
      );

      return `${header}.${payload}.${Buffer.from(signature).toString('base64url')}`;
    },
    async rotate() {
      key = await newKey();
    },
    setDown(value) {
      down = value;
    },
    stop: () => server.stop(true),
  };
}
