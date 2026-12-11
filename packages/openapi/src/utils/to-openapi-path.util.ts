/** A Bun route path as an OpenAPI path: ':id' → '{id}', a final '*' or '*name' → '{name}'. */
export function toOpenApiPath(path: string): {
  path: string;
  params: Array<{ name: string; wildcard: boolean }>;
} {
  const params: Array<{ name: string; wildcard: boolean }> = [];
  const segments = path.split('/');
  const out = segments.map((seg, i) => {
    let name: string;
    let wildcard = false;

    if (seg.startsWith('*') && i === segments.length - 1) {
      name = seg.slice(1) || 'wildcard';
      wildcard = true;
    } else if (seg.startsWith(':')) {
      // Like Bun, a segment is named after its last ':' ('/:from-:to' → to).
      name = seg.slice(seg.lastIndexOf(':') + 1);
    } else {
      return seg;
    }

    while (params.some((p) => p.name === name)) name = `${name}_`;

    params.push({ name, wildcard });

    return `{${name}}`;
  });

  return { path: out.join('/') || '/', params };
}
