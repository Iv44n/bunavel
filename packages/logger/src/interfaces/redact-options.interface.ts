export interface RedactOptions {
  /**
   * Field paths to censor: dots and brackets (`req.headers["x-api-key"]`), `*` for any key at
   * one level (`*.password`). Added to the defaults (authorization and cookie headers).
   */
  paths?: string[];
  /** Censor any field whose key names a secret (`password`, `apiKey`, `x-auth-token`). Default true. */
  keys?: boolean;
  /** Strip URLs with credentials, bearer tokens, JWTs and `secret=...` pairs from messages and error texts. Default true. */
  messages?: boolean;
  /** What replaces a censored value. Default `'[redacted]'`. */
  censor?: string;
}
