/** The methods the client calls; the map holds only routes with one of them. */
export const CLIENT_METHODS: ReadonlySet<string> = new Set([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
]);

/** The map's first line. */
export const ROUTE_MAP_HEADER =
  '// Written by `bunavel routes`: the typed client map (bunavel/client). Do not edit.';
