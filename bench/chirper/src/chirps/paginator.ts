/** Pages stop at 2^32 - 1, so `(page - 1) * perPage` stays a safe integer. */
const MAX_PAGE = 4294967295;
const U64_MAX = 18446744073709551615n;
const ON_EACH_SIDE = 3;

/**
 * The `page` query value as a page number: an unsigned integer clamped to 1..2^32-1. Anything
 * else (missing, `abc`, `-1`, past 2^64) is page 1.
 */
export function pageNumber(requested: string | null): number {
  if (requested === null || !/^\+?[0-9]+$/.test(requested)) return 1;

  const digits = requested.replace(/^\+/, '').replace(/^0+(?=\d)/, '');

  if (digits.length > 10) return BigInt(digits) > U64_MAX ? 1 : MAX_PAGE;

  return Math.min(Math.max(Number(digits), 1), MAX_PAGE);
}

/** The URL page links are built from: the request's origin and path, without trailing slashes. */
export function pagePath(url: URL): string {
  const path = url.pathname.replace(/^\/+|\/+$/g, '');

  return path ? `${url.origin}/${path}` : url.origin;
}

interface PageLink {
  url: string | null;
  label: string;
  page?: number | null;
  active: boolean;
}

export interface PageJson<T> {
  current_page: number;
  data: T[];
  first_page_url: string;
  from: number | null;
  last_page: number;
  last_page_url: string;
  links: PageLink[];
  next_page_url: string | null;
  path: string;
  per_page: number;
  prev_page_url: string | null;
  to: number | null;
  total: number;
}

/**
 * A length-aware page: the items, the total, and the links clients follow. The JSON keys come in
 * alphabetical order, and links show three pages on each side of the current one.
 */
export function paginate<T>(
  items: T[],
  total: number,
  perPage: number,
  current: number,
  path: string,
): PageJson<T> {
  const last = Math.max(Math.ceil(total / perPage), 1);
  const url = (n: number) => `${path}?page=${Math.max(n, 1)}`;
  const prev = current > 1 ? url(current - 1) : null;
  const more = current < last;
  const next = more ? url(current + 1) : null;
  const offset = (current - 1) * perPage;
  const count = items.length;

  const links: PageLink[] = [
    { url: prev, label: '&laquo; Previous', page: current > 1 ? current - 1 : null, active: false },
  ];

  windows(current, last).forEach(([from, to], index) => {
    if (index > 0) links.push({ url: null, label: '...', active: false });

    for (let page = from; page <= to; page++)
      links.push({ url: url(page), label: String(page), page, active: page === current });
  });

  links.push({ url: next, label: 'Next &raquo;', page: more ? current + 1 : null, active: false });

  return {
    current_page: current,
    data: items,
    first_page_url: url(1),
    from: count === 0 ? null : offset + 1,
    last_page: last,
    last_page_url: url(last),
    links,
    next_page_url: next,
    path,
    per_page: perPage,
    prev_page_url: prev,
    to: count === 0 ? null : offset + count,
    total,
  };
}

/** The runs of page numbers the links show, with a `...` between runs. */
function windows(current: number, last: number): [number, number][] {
  const side = ON_EACH_SIDE;

  if (last < side * 2 + 8) return [[1, last]];

  const window = side + 4;
  const finish: [number, number] = [last - 1, last];

  if (current <= window) return [[1, window + side], finish];

  if (current > last - window)
    return [
      [1, 2],
      [last + 1 - (window + side), last],
    ];

  return [[1, 2], [current - side, current + side], finish];
}
