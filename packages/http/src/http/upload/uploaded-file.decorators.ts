import { parseSize } from './parse-size';
import type {
  FileOptions,
  FileRule,
  MultipleFilesOptions,
  RequiredOf,
  SingleFileOptions,
} from './upload.interface';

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
