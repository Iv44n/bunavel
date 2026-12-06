/** A Host header trimmed and lowercased (ports are compared by the caller). */
export function normalizeHost(host: string): string {
  return host.trim().toLowerCase();
}
