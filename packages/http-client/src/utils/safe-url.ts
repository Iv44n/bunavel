/** `url` as a string without its username and password, for errors and spans. */
export function safeUrl(url: URL): string {
  if (url.username === '' && url.password === '') return url.href;

  const copy = new URL(url);

  copy.username = '';
  copy.password = '';

  return copy.href;
}
