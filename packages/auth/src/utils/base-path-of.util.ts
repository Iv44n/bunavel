export function basePathOf(options: unknown): string {
  const basePath =
    typeof options === 'object' && options !== null && 'basePath' in options
      ? options.basePath
      : undefined;

  return typeof basePath === 'string' && basePath !== '' ? basePath : '/api/auth';
}
