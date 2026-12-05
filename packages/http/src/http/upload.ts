import {
  BadRequestException,
  PayloadTooLargeException,
  ValidationException,
  type ValidationIssue,
} from './exceptions';

/** The `FormData` Bun's `Request.formData()` resolves to (iterable, entries are `string | File`). */
export type RequestFormData = Awaited<ReturnType<Request['formData']>>;

/** Bytes, or a string with a unit: `'512kb'`, `'2mb'`, `'1.5gb'` (binary multiples: 1kb = 1024 bytes). */
export type Size = number | `${number}${'b' | 'kb' | 'mb' | 'gb'}`;

export interface FileOptions {
  /** Largest accepted file. A bigger one answers 413. */
  maxSize?: Size;
  /**
   * Accepted MIME types, exact (`'image/png'`) or by family (`'image/*'`; the full wildcard
   * accepts any file, including one with no type). Parameters such as `;charset=utf-8` are ignored. Bun sets `File.type` from
   * the file name's extension and ignores the part's `Content-Type` (Bun 1.4.5), so this is a
   * friendlier way to filter by name, not a check of the content. Anything else answers 400.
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
type RequiredOf<O> = O extends { optional: infer X }
  ? [X] extends [false | undefined]
    ? true
    : false
  : true;

/**
 * One file under a multipart field: `ctx.files.avatar` is a Bun `File`
 * (Nest's `FileInterceptor('avatar')` + `@UploadedFile()`).
 *
 *   @Post('/avatar', { files: { avatar: UploadedFile({ maxSize: '2mb', types: ['image/*'] }) } })
 */
export function UploadedFile<const O extends SingleFileOptions = {}>(
  options?: O,
): FileRule<'one', RequiredOf<O>> {
  const rule = baseRule(options, 'UploadedFile');
  return { ...rule, many: false, optional: options?.optional === true, minCount: 0, maxCount: 1 };
}

/**
 * Several files under one multipart field: `ctx.files.photos` is a `File[]` (empty when none
 * were sent, unless `minCount` says otherwise). Nest's `FilesInterceptor('photos', maxCount)`.
 */
export function UploadedFiles(options?: MultipleFilesOptions): FileRule<'many', true> {
  const rule = baseRule(options, 'UploadedFiles');
  const { maxCount, minCount = 0 } = options ?? {};
  for (const [name, n] of [
    ['maxCount', maxCount],
    ['minCount', minCount],
  ] as const) {
    if (n !== undefined && (!Number.isInteger(n) || n < 0))
      throw new TypeError(`UploadedFiles(): ${name} must be a non-negative integer`);
  }
  if (maxCount !== undefined && minCount > maxCount)
    throw new TypeError('UploadedFiles(): minCount is larger than maxCount');
  return { ...rule, many: true, optional: minCount === 0, minCount, maxCount };
}

function baseRule(options: FileOptions | undefined, where: string) {
  const types = options?.types?.map((t) => {
    const type = t.trim().toLowerCase();
    if (!/^[a-z0-9!#$&^_.+-]+\/(?:\*|[a-z0-9!#$&^_.+-]+)$/.test(type) && type !== '*/*')
      throw new TypeError(`${where}(): '${t}' is not a MIME type (use 'image/png' or 'image/*')`);
    return type;
  });
  const extensions = options?.extensions?.map((e) => {
    const ext = e.trim().toLowerCase().replace(/^\./, '');
    if (ext === '' || ext.includes('.') || ext.includes('/'))
      throw new TypeError(`${where}(): '${e}' is not a file extension (use '.png')`);
    return `.${ext}`;
  });
  return {
    maxSize: options?.maxSize === undefined ? undefined : parseSize(options.maxSize, where),
    types,
    extensions,
  };
}

const UNITS: Record<string, number> = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 };

/** `'2mb'` → 2097152. Numbers are bytes. */
export function parseSize(size: Size, where = 'size'): number {
  const match =
    typeof size === 'string' ? /^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)$/i.exec(size.trim()) : null;
  const bytes =
    typeof size === 'number'
      ? size
      : match
        ? Number(match[1]) * UNITS[match[2]!.toLowerCase()]!
        : NaN;
  if (!Number.isFinite(bytes) || bytes < 0)
    throw new TypeError(`${where}: invalid size '${String(size)}' (use bytes or '512kb', '2mb')`);
  return Math.floor(bytes);
}

/** Room for text fields and multipart framing in a body limit derived from file rules. */
const FIELDS_ALLOWANCE = 1024 * 1024;
/** Each file part's boundary and headers (Content-Disposition with a long file name, Content-Type). */
const PART_OVERHEAD = 512;

/**
 * The body limit a route gets from its options: `maxBodySize` when given; otherwise, when every
 * file rule bounds its size (and count), the most those files can add up to plus 1 MiB for
 * fields and framing (plus 512 bytes of part headers per file). Undefined leaves only the server's `maxRequestBodySize`.
 */
export function routeBodyLimit(options: {
  files?: FilesSpec;
  maxBodySize?: Size;
}): number | undefined {
  if (options.maxBodySize !== undefined) return parseSize(options.maxBodySize, 'maxBodySize');
  const rules = options.files ? Object.values(options.files) : [];
  if (rules.length === 0) return undefined;
  let total = FIELDS_ALLOWANCE;
  for (const rule of rules) {
    if (rule.maxSize === undefined || rule.maxCount === undefined) return undefined;
    total += (rule.maxSize + PART_OVERHEAD) * rule.maxCount;
  }
  return total;
}

/** Something whose body can be parsed: the request itself, or a Response over its capped bytes. */
export type BodySource = Pick<Request, 'json' | 'text' | 'formData'>;

/** Throws 413 when the declared Content-Length is over `limit`. */
export function checkContentLength(req: Request, limit: number): void {
  const length = req.headers.get('content-length');
  if (length !== null && Number(length) > limit) throw tooLarge(limit);
}

/**
 * The request, with its body capped at `limit` bytes: a larger Content-Length answers 413 before
 * anything is read; a body without one (chunked) is read up to the limit and refused past it.
 * Bun itself already refuses anything over the server's `maxRequestBodySize`.
 */
export function limitBody(req: Request, limit: number): BodySource | Promise<BodySource> {
  if (req.headers.has('content-length')) {
    checkContentLength(req, limit);
    return req;
  }
  if (req.body === null) return req;
  // A Response, not a Request: req.url may be relative (Bun keeps an empty or invalid Host).
  const type = req.headers.get('content-type');
  return readCapped(req.body, limit).then(
    (body) => new Response(body, type === null ? undefined : { headers: { 'content-type': type } }),
  );
}

async function readCapped(stream: ReadableStream<Uint8Array>, limit: number): Promise<Blob> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return new Blob(chunks);
    size += value.byteLength;
    if (size > limit) {
      void reader.cancel().catch(() => {});
      throw tooLarge(limit);
    }
    chunks.push(value);
  }
}

const tooLarge = (limit: number) =>
  new PayloadTooLargeException({ message: `Request body is larger than ${limit} bytes`, limit });

export const isMultipart = (req: Request): boolean =>
  /^multipart\/form-data\s*(?:;|$)/i.test(req.headers.get('content-type') ?? '');

/** A browser sends an empty file input as a nameless, empty part: treat it as no file. */
const isEmptyPart = (file: File): boolean => file.size === 0 && !file.name;

/**
 * Splits a parsed multipart body into the declared files (validated against their rules) and
 * the text fields (a repeated field becomes an array). Size and count violations answer 413;
 * a missing, unexpected or wrongly typed file answers 400 with every issue listed.
 */
export function extractUpload(
  form: RequestFormData,
  spec: FilesSpec,
): { files: Record<string, File | File[] | undefined>; fields: Record<string, unknown> } {
  // No prototype: a field named __proto__ is just a field.
  const fields: Record<string, unknown> = Object.create(null);
  const found = new Map<string, File[]>();
  const issues: ValidationIssue[] = [];
  for (const [name, value] of form) {
    const rule = Object.hasOwn(spec, name) ? spec[name] : undefined;
    if (typeof value === 'string') {
      if (rule) issues.push({ in: 'files', path: name, message: 'Expected a file' });
      else if (Object.hasOwn(fields, name)) {
        const prev = fields[name];
        fields[name] = Array.isArray(prev) ? [...prev, value] : [prev, value];
      } else fields[name] = value;
      continue;
    }
    if (isEmptyPart(value)) continue;
    if (!rule) {
      issues.push({ in: 'files', path: name, message: 'Unexpected file' });
      continue;
    }
    let list = found.get(name);
    if (!list) found.set(name, (list = []));
    if (!rule.many && list.length > 0) {
      // Several files where one is expected: a client mistake, not an oversized request.
      if (list.length === 1)
        issues.push({ in: 'files', path: name, message: 'Only one file is accepted' });
      list.push(value);
      continue;
    }
    list.push(value);
    if (rule.maxCount !== undefined && list.length > rule.maxCount) {
      throw new PayloadTooLargeException({
        message: `At most ${rule.maxCount} files are accepted in '${name}'`,
        field: name,
        maxCount: rule.maxCount,
      });
    }
    if (rule.maxSize !== undefined && value.size > rule.maxSize) {
      throw new PayloadTooLargeException({
        message: `File in '${name}' is larger than ${rule.maxSize} bytes`,
        field: name,
        maxSize: rule.maxSize,
      });
    }
    if (rule.types && !rule.types.some((t) => typeMatches(t, value.type))) {
      issues.push({
        in: 'files',
        path: name,
        message: `File type '${essence(value.type) || 'unknown'}' is not accepted (expected ${rule.types.join(', ')})`,
      });
    }
    if (rule.extensions && !rule.extensions.includes(extensionOf(value.name))) {
      issues.push({
        in: 'files',
        path: name,
        message: `File extension '${extensionOf(value.name) || 'none'}' is not accepted (expected ${rule.extensions.join(', ')})`,
      });
    }
  }
  const files: Record<string, File | File[] | undefined> = {};
  for (const name of Object.keys(spec)) {
    const rule = spec[name]!;
    const list = found.get(name) ?? [];
    if (list.length < rule.minCount || (!rule.many && !rule.optional && list.length === 0)) {
      issues.push({
        in: 'files',
        path: name,
        message: rule.many ? `At least ${rule.minCount} file(s) required` : 'File is required',
      });
    }
    files[name] = rule.many ? list : list[0];
  }
  if (issues.length > 0) throw new ValidationException(issues);
  return { files, fields };
}

const essence = (type: string): string => type.split(';', 1)[0]!.trim().toLowerCase();

function typeMatches(pattern: string, type: string): boolean {
  if (pattern === '*/*') return true;
  const actual = essence(type);
  if (actual === '') return false;
  if (pattern.endsWith('/*')) return actual.startsWith(pattern.slice(0, -1));
  return actual === pattern;
}

/** The lowercased extension with its dot (`'.png'`), or `''`. A leading dot (`.env`) isn't one. */
function extensionOf(name: string | undefined): string {
  if (!name) return '';
  const base = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot).toLowerCase() : '';
}

/**
 * A fresh, time-ordered name for storing an upload: `Bun.randomUUIDv7()` plus the file's
 * extension (when it's plain alphanumerics). The client's file name never reaches the path.
 *
 *   await Bun.write(`./uploads/${randomFilename(file)}`, file);
 */
export function randomFilename(file: { name?: string }): string {
  const ext = extensionOf(file.name);
  return Bun.randomUUIDv7() + (/^\.[a-z0-9]{1,16}$/.test(ext) ? ext : '');
}

export const malformedMultipart = () => new BadRequestException('Malformed multipart body');
