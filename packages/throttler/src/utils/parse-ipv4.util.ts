export function parseIpv4(addr: string): number[] | undefined {
  const parts = addr.split('.');

  if (parts.length !== 4) return undefined;

  const out: number[] = [];

  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return undefined;

    const n = Number(p);

    if (n > 255) return undefined;

    out.push(n);
  }

  return out;
}
