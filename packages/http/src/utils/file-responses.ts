import { access, constants, stat } from 'node:fs/promises';
import type { BunFile } from 'bun';
import { fileErrorResponse } from './uncaught';

/** Responses made from a returned `Bun.file()`, so app.handle() can check the file as Bun.serve does. */
const files = new WeakMap<Response, BunFile>();

/** A `Bun.file()`: a Blob with a path. */
export const isBunFile = (value: unknown): value is BunFile =>
  value instanceof Blob &&
  typeof (value as Partial<BunFile>).exists === 'function' &&
  typeof (value as Partial<BunFile>).name === 'string';

/** Records that `response` sends `file`. Returns `response`. */
export function fromFile(response: Response, file: BunFile): Response {
  files.set(response, file);

  return response;
}

/**
 * In-process dispatch: Bun.serve answers 404 for a `Bun.file()` that doesn't exist or is a
 * directory, and 403 for one it may not read (Bun 1.5), where a Response alone would say 200 and fail when read. The
 * same answer here; undefined when the file can be read, or `response` sends no file.
 */
export async function unreadableFile(response: Response): Promise<Response | undefined> {
  const file = files.get(response);

  if (!file?.name) return undefined;

  try {
    if ((await stat(file.name)).isDirectory())
      return fileErrorResponse(Object.assign(new Error('EISDIR'), { code: 'EISDIR' }));

    await access(file.name, constants.R_OK);

    return undefined;
  } catch (error) {
    return fileErrorResponse(error);
  }
}
