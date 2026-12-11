import type { Application } from 'bunavel';

export type GqlBody = { data?: any; errors?: any[] };

/** POSTs an operation to the app in-process; returns the status and parsed body. */
export async function gql(
  app: Application,
  query: string,
  variables?: Record<string, unknown>,
  headers: Record<string, string> = {},
  path = '/graphql',
): Promise<{ status: number; body: GqlBody }> {
  const res = await app.handle(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ query, variables }),
  });

  return { status: res.status, body: (await res.json()) as GqlBody };
}
