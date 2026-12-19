/** `GET https://api.example.com/users/1`: the method and URL without query or credentials, for messages. */
export function describeRequest(method: string, url: string): string {
  try {
    const u = new URL(url);

    return `${method} ${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return `${method} ${url}`;
  }
}
