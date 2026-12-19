/**
 * The status Bun.serve gives a `Bun.file()` response it can't open (Bun 1.5): 404 for a
 * missing file or a directory, 403 for one it may not read. Bun still runs the `error` handler first, with
 * the open's error, so this answers the same; undefined for any other error.
 */
export function fileErrorResponse(error: unknown): Response | undefined {
  const code = (error as { code?: unknown } | null)?.code;

  if (code === 'ENOENT' || code === 'EISDIR')
    return Response.json({ statusCode: 404, message: 'Not Found' }, { status: 404 });

  if (code === 'EACCES' || code === 'EPERM')
    return Response.json({ statusCode: 403, message: 'Forbidden' }, { status: 403 });

  return undefined;
}

export const uncaught = (error: unknown) => {
  const file = fileErrorResponse(error);

  if (file) return file;

  console.error('[bunavel] Uncaught server error:', error);

  return Response.json({ statusCode: 500, message: 'Internal Server Error' }, { status: 500 });
};
