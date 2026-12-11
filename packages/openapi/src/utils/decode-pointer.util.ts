export function decodePointer(token: string): string {
  let decoded = token;

  try {
    decoded = decodeURIComponent(token);
  } catch {
    // Not percent-encoded after all.
  }

  return decoded.replaceAll('~1', '/').replaceAll('~0', '~');
}
