import type { QueryParams } from '../http-client.types';
import { checkHttpUrl } from './check-http-url';
import { mergeQuery } from './merge-query';

/** Absolute only with `scheme://`: `items:batchGet` and `localhost:3000/x` are paths. */
const ABSOLUTE = /^[a-z][a-z\d+\-.]*:\/\//i;

/**
 * The URL of a request: `path` as it is when absolute, else appended to `baseUrl`'s path
 * (`'https://api.x.com/v1'` + `'/users'` is `/v1/users`). Its query is merged by key: the
 * client's, then the path's own, then the request's (see mergeQuery).
 */
export function buildUrl(
  baseUrl: string | undefined,
  path: string | URL,
  clientQuery: QueryParams | undefined,
  query: QueryParams | undefined,
): URL {
  let url: URL;
  let own: URLSearchParams;

  if (path instanceof URL || ABSOLUTE.test(path)) {
    url = checkHttpUrl(new URL(path), 'HttpClient');
    own = new URLSearchParams(url.search);
  } else if (baseUrl !== undefined) {
    const cut = path.search(/[?#]/);
    const pathname = cut === -1 ? path : path.slice(0, cut);
    const rest = cut === -1 ? '' : path.slice(cut);
    const hash = rest.indexOf('#');

    url = new URL(baseUrl);

    // An empty path is the base itself: `get('')` on `.../v1` requests `.../v1`, not `.../v1/`.
    if (pathname !== '')
      url.pathname = `${url.pathname.replace(/\/+$/, '')}/${pathname.replace(/^\/+/, '')}`;

    own = new URLSearchParams(hash === -1 ? rest : rest.slice(0, hash));
    url.hash = hash === -1 ? '' : rest.slice(hash);
  } else {
    throw new TypeError(`HttpClient: '${path}' is a relative URL and the client has no baseUrl`);
  }

  url.search = mergeQuery(clientQuery, own, query).toString();

  return url;
}
