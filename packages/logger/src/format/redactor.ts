import { isSecretKey, redactText } from '@bunavel/core/internal';
import type { ResolvedRedact } from '../interfaces/resolved-logger-options.interface';

/** One level of the compiled path trie: `*` matches any key. */
export interface PathNode {
  readonly children: Map<string, PathNode>;
  leaf: boolean;
}

const node = (): PathNode => ({ children: new Map(), leaf: false });

/** `req.headers["x-api-key"]` → `['req', 'headers', 'x-api-key']`. */
export function parsePath(path: string): string[] {
  const parts: string[] = [];
  const re = /\[\s*(["'])(.*?)\1\s*\]|\[\s*(\d+)\s*\]|([^.[\]]+)/g;

  for (let m = re.exec(path); m !== null; m = re.exec(path)) parts.push(m[2] ?? m[3] ?? m[4]!);

  if (parts.length === 0) throw new Error(`LoggerModule: invalid redact path "${path}"`);

  return parts;
}

const KEY_CACHE_LIMIT = 5000;
/** Characters past a string's cut that are scanned for credentials with it. */
const CUT_MARGIN = 256;
/** Texts whose redaction is remembered: short ones (messages are mostly literals). */
const TEXT_CACHE_LIMIT = 2000;
const TEXT_CACHE_MAX_LENGTH = 256;

/** Censors configured paths, secret-named keys, and credentials inside texts. */
export class Redactor {
  readonly root: PathNode = node();
  readonly censor: string;
  private readonly keys: boolean;
  private readonly messages: boolean;
  private readonly secretKeys = new Map<string, boolean>();
  private readonly clean = new Set<string>();

  constructor(options: ResolvedRedact) {
    this.censor = options.censor;
    this.keys = options.keys;
    this.messages = options.messages;

    for (const path of options.paths) {
      let at = this.root;

      for (const part of parsePath(path)) {
        let next = at.children.get(part);

        if (!next) at.children.set(part, (next = node()));

        at = next;
      }

      at.leaf = true;
    }
  }

  /** The trie nodes active under `key`, given the active ones above it (undefined: none). */
  step(nodes: readonly PathNode[] | undefined, key: string): PathNode[] | undefined {
    if (!nodes) return undefined;

    let out: PathNode[] | undefined;

    for (const n of nodes) {
      const exact = n.children.get(key);

      if (exact) (out ??= []).push(exact);

      const any = n.children.get('*');

      if (any) (out ??= []).push(any);
    }

    return out;
  }

  /** Whether the value under `key` (reached through `nodes`) is censored. */
  hides(key: string, nodes: readonly PathNode[] | undefined): boolean {
    if (nodes) for (const n of nodes) if (n.leaf) return true;

    if (!this.keys) return false;

    let secret = this.secretKeys.get(key);

    if (secret === undefined) {
      secret = isSecretKey(key);

      if (this.secretKeys.size < KEY_CACHE_LIMIT) this.secretKeys.set(key, secret);
    }

    return secret;
  }

  /**
   * A message, error text or string field with credentials stripped (when `messages` is on):
   * URL userinfo, auth schemes, JWTs, `secret=...` pairs (query values included). Callers cut
   * strings to the length limit first, so this stays linear on a bounded input.
   */
  /**
   * `value` cut to `max` characters with credentials stripped. A long one is redacted with
   * CUT_MARGIN characters past the cut first, so a credential straddling it (a DSN whose
   * password the cut would split) is seen whole and none of it is kept.
   */
  cut(value: string, max: number): string {
    if (value.length <= max) return this.text(value);

    const head = this.messages ? this.text(value.slice(0, max + CUT_MARGIN)) : value;

    return `${head.slice(0, max)}…[+${value.length - max} chars]`;
  }

  text(value: string): string {
    if (!this.messages) return value;

    // Messages and field values repeat ('user logged in', '/users/:id'): a short text found
    // to hold nothing to redact is remembered, so its regexes run once. Only clean texts are
    // kept (a credential never stays in memory here), as copies of their own (a slice of a
    // large string would keep all of it alive); the set is emptied when full.
    const short = value.length <= TEXT_CACHE_MAX_LENGTH;

    if (short && this.clean.has(value)) return value;

    const out = redactText(value, Infinity, Infinity, 'credentials');

    if (short && out === value) {
      if (this.clean.size >= TEXT_CACHE_LIMIT) this.clean.clear();

      this.clean.add(Buffer.from(value).toString());
    }

    return out;
  }
}
