import { timingSafeEqual } from 'node:crypto';
import type { S3FilePresignOptions } from 'bun';
import { DEFAULT_PRESIGN_EXPIRY, MIN_SECRET_LENGTH } from '../storage.constants';
import { localKey } from '../utils/local-key';

/** What a valid signed URL grants: reading `key`, with optional response header overrides. */
export interface SignedRead {
  key: string;
  type: string | undefined;
  disposition: string | undefined;
}

/** Why a URL does not grant a read: not one of ours (404), or a bad or expired signature (403). */
export type SignedReadError = 'not-found' | 'forbidden' | 'expired';

const READ_METHODS = new Set(['GET', 'HEAD']);

/** A header value Bun sends as given: Latin-1 without control characters other than tab. */
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]*$/;

function headerValue(name: string, value: string | undefined): string | undefined {
  if (!value) return undefined;

  if (!HEADER_VALUE.test(value))
    throw new TypeError(
      `LocalDisk.presign(): \`${name}\` is not a valid header value (Latin-1 only, no CR, LF or other control characters); for a non-ASCII file name use filename*=UTF-8''<percent-encoded name>`,
    );

  return value;
}

/**
 * Signs and verifies a LocalDisk's URLs: `<url>/<key>?expires=<unix s>&signature=<hex>`
 * (plus `type` and `disposition` when given), the signature an HMAC-SHA256 with the secret
 * over the serve path, the key, the expiry and those overrides. The path binds a URL to its
 * disk: one signed for `/files/public/x` does not verify at `/files/private/x`.
 */
export class LocalSigner {
  /** The URL's path, without a trailing slash: the route that serves these URLs. */
  readonly path: string;
  private readonly base: string;

  constructor(
    url: string,
    private readonly secret: string,
  ) {
    if (secret.length < MIN_SECRET_LENGTH)
      throw new TypeError(
        `LocalDisk: \`secret\` must be at least ${MIN_SECRET_LENGTH} characters (e.g. crypto.randomBytes(32).toString('hex'))`,
      );

    // `//cdn.example.com/files` would name a host, which a path-only base would drop.
    if (url.startsWith('//'))
      throw new TypeError(
        `LocalDisk: \`url\` must be an absolute URL (https://...) or a path (/files), not protocol-relative ("${url}")`,
      );

    const parsed = new URL(url, 'http://localhost');

    if (parsed.search || parsed.hash)
      throw new TypeError(`LocalDisk: \`url\` must not have a query or a fragment ("${url}")`);

    this.path = parsed.pathname.replace(/\/+$/, '');

    if (this.path === '')
      throw new TypeError(
        `LocalDisk: \`url\` needs a path to serve files under, as /files ("${url}")`,
      );

    const absolute = /^[a-z][a-z0-9+.-]*:/i.test(url);

    this.base = absolute ? `${parsed.origin}${this.path}` : this.path;
  }

  sign(key: string, options: S3FilePresignOptions = {}): string {
    const method = options.method ?? 'GET';

    if (!READ_METHODS.has(method))
      throw new TypeError(
        `LocalDisk.presign(): only GET and HEAD URLs can be signed, not ${method}; upload through your own route`,
      );

    const expiresIn = options.expiresIn ?? DEFAULT_PRESIGN_EXPIRY;

    if (!Number.isFinite(expiresIn) || expiresIn <= 0)
      throw new TypeError('LocalDisk.presign(): `expiresIn` must be a positive number of seconds');

    const expires = Math.floor(Date.now() / 1000) + Math.ceil(expiresIn);

    // As milliseconds too, for the expiry check.
    if (!Number.isSafeInteger(expires * 1000))
      throw new TypeError('LocalDisk.presign(): `expiresIn` is too large');

    const type = headerValue('type', options.type);
    const disposition = headerValue('contentDisposition', options.contentDisposition);
    const params = new URLSearchParams({ expires: String(expires) });

    if (type !== undefined) params.set('type', type);

    if (disposition !== undefined) params.set('disposition', disposition);

    params.set('signature', this.signature(key, expires, type, disposition));

    return `${this.base}/${key.split('/').map(encodeURIComponent).join('/')}?${params}`;
  }

  /** The read `url` grants, or why it grants none. `now` is in ms. */
  verify(url: URL, now = Date.now()): SignedRead | SignedReadError {
    if (!url.pathname.startsWith(`${this.path}/`)) return 'not-found';

    let key: string;

    try {
      const decoded = url.pathname
        .slice(this.path.length + 1)
        .split('/')
        .map(decodeURIComponent)
        .join('/');

      key = localKey(decoded);

      if (key !== decoded) return 'not-found';
    } catch {
      return 'not-found';
    }

    const q = url.searchParams;
    const expiresParam = q.get('expires') ?? '';
    const expires = Number(expiresParam);
    const signature = q.get('signature') ?? '';
    const type = q.get('type') ?? undefined;
    const disposition = q.get('disposition') ?? undefined;

    if (!/^\d+$/.test(expiresParam) || !Number.isSafeInteger(expires * 1000)) return 'forbidden';

    // sign() never writes an empty override: an empty one was added to the URL, and would
    // otherwise verify as absent yet blank the header it names.
    if (type === '' || disposition === '') return 'forbidden';

    const expected = Buffer.from(this.signature(key, expires, type, disposition));
    const given = Buffer.from(signature);

    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return 'forbidden';

    if (expires * 1000 <= now) return 'expired';

    return { key, type, disposition };
  }

  /** Whether `other` signs with the same secret (so the two disks' URLs differ only by path). */
  sharesSecretWith(other: LocalSigner): boolean {
    return this.secret === other.secret;
  }

  private signature(
    key: string,
    expires: number,
    type: string | undefined,
    disposition: string | undefined,
  ): string {
    // JSON keeps the fields apart whatever characters a key holds.
    const payload = JSON.stringify([this.path, key, expires, type ?? '', disposition ?? '']);

    return new Bun.CryptoHasher('sha256', this.secret).update(payload).digest('hex');
  }
}
