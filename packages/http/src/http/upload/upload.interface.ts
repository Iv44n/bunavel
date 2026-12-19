/** The `FormData` Bun's `Request.formData()` resolves to (iterable, entries are `string | File`). */
export type RequestFormData = Awaited<ReturnType<Request['formData']>>;

/** Bytes, or a string with a unit: `'512kb'`, `'2mb'`, `'1.5gb'` (binary multiples: 1kb = 1024 bytes). */
export type Size = number | `${number}${'b' | 'kb' | 'mb' | 'gb'}`;

export interface FileOptions {
  /** Largest accepted file. A bigger one answers 413. */
  maxSize?: Size;
  /**
   * Accepted MIME types, exact (`'image/png'`) or by family (`'image/*'`; the full wildcard
   * accepts any file, including one with no type). Parameters such as `;charset=utf-8` are
   * ignored. Two types must match:
   * - `File.type`. Bun takes it from the part's `Content-Type`; from the file name's extension
   *   when the client sends none or `application/octet-stream`, and always for active-content
   *   extensions (`.html`, `.htm`, `.shtml`, `.xhtml`, `.xht`, `.svg`, `.svgz`, `.xml`, `.xsl`,
   *   `.xslt`, `.js`, `.mjs`, `.cjs`).
   * - The type of the name's extension, when Bun knows it: `x.pdf` sent as `image/png` is refused
   *   by `image/*`. A name without an extension, or with one Bun doesn't know, checks only the
   *   first: `x.phtml` sent as `image/png` passes `image/*`, so list `extensions` too.
   *
   * Neither proves what the bytes are. Anything else answers 400.
   */
  types?: readonly string[];
  /** Accepted file name extensions, with or without the dot, case-insensitive (`['.png', 'jpg']`). */
  extensions?: readonly string[];
}

export interface SingleFileOptions extends FileOptions {
  /** Default false: a missing file answers 400. When true, `ctx.files.x` is `File | undefined`. */
  optional?: boolean;
}

export interface MultipleFilesOptions extends FileOptions {
  /** Most files accepted under the field. More answer 413. */
  maxCount?: number;
  /** Default 0. Fewer files answer 400. */
  minCount?: number;
}

declare const kind: unique symbol;

/** A rule for one multipart field, from `UploadedFile()` or `UploadedFiles()`. */
export interface FileRule<
  K extends 'one' | 'many' = 'one' | 'many',
  Required extends boolean = boolean,
> {
  readonly [kind]?: { k: K; r: Required };
  readonly many: K extends 'many' ? true : false;
  readonly optional: boolean;
  readonly maxSize: number | undefined;
  readonly minCount: number;
  readonly maxCount: number | undefined;
  readonly types: readonly string[] | undefined;
  readonly extensions: readonly string[] | undefined;
}

/** Route option `files`: the multipart fields that carry files, by field name. */
export type FilesSpec = Record<string, FileRule>;

/** `ctx.files`, typed from the route's `files` option. */
export type UploadedFilesOf<S> = S extends FilesSpec
  ? {
      readonly [K in keyof S]: S[K] extends FileRule<'many', boolean>
        ? File[]
        : S[K] extends FileRule<'one', true>
          ? File
          : File | undefined;
    }
  : undefined;

/** Required unless `optional` may be true: a non-literal boolean gives `File | undefined`. */
export type RequiredOf<O> = O extends { optional: infer X }
  ? [X] extends [false | undefined]
    ? true
    : false
  : true;
