export interface RenderOptions {
  /** Pretty-print the HTML (React Email's `pretty`). Default false. */
  pretty?: boolean;
  /** Generate the plain-text part from the HTML when `text` isn't given. Default true. */
  plainText?: boolean;
}
