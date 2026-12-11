import { $ } from 'bun';

export type Scenario = {
  name: string;
  method: 'GET' | 'POST' | 'OPTIONS';
  path: string;
  body?: string;
  /** A request body read from this file (oha `-D`), for multipart uploads. */
  bodyFile?: string;
  headers?: Record<string, string>;
  /** The expected status; with a list, any of them counts (e.g. 200 or 204 for a preflight). */
  expect: number | number[];
  /**
   * Scenarios with a group run against a separate server process started with
   * BENCH_GROUP=<group>, so their extra setup (global middleware, static dirs, a throttler)
   * never touches other scenarios' numbers.
   */
  group?: string;
  /** Response headers every server must send, with these exact values. */
  expectHeaders?: Record<string, string>;
  /** Response headers that must be present (values differ per server, e.g. random ids). */
  present?: string[];
  /**
   * A rate-limited route: two more requests must show the remaining count going down
   * (`RateLimit-Remaining` or `X-RateLimit-Remaining`), so a limiter that isn't counting fails.
   */
  counting?: boolean;
  /** Servers (name prefixes) that run this scenario; the rest are skipped with `skipNote`. */
  only?: string[];
  skipNote?: string;
  /** Servers (name prefixes) without an equivalent, with the reason shown as "n/a". */
  na?: Record<string, string>;
  /** What every server must answer alike (default: both); headers are checked either way. */
  compare?: { body?: boolean; cookie?: boolean };
  /** Request headers fetched from the server before timing (a session cookie, a CSRF token). */
  setup?: (base: string) => Promise<Record<string, string>>;
  /** Extra checks on the happy-path response; throw to fail the server. */
  verify?: (res: Response, text: string, base: string) => Promise<void> | void;
  /**
   * `{uuid}` in a header value is replaced per request. oha sends the same headers every
   * time, so these scenarios use the built-in Bun client (on every server alike).
   */
  perRequest?: boolean;
};

export type Measurement = { rps: number; p50: number; p99: number; errors: number };

export const oha = Bun.which('oha');
export const CLIENTS = Number(process.env.CLIENTS ?? 4);
export const CONNS = Number(process.env.CONNS ?? 32); // per client process
const expected = (s: Scenario) => (Array.isArray(s.expect) ? s.expect : [s.expect]);

export async function waitUp(url: string) {
  for (let i = 0; i < 300; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {}

    await Bun.sleep(100);
  }

  throw new Error(`server at ${url} never came up`);
}

/** `name=value` pairs of every Set-Cookie on a response, as one Cookie header. */
export const cookiesOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0]!)
    .join('; ');

const fill = (headers: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k, v.replaceAll('{uuid}', crypto.randomUUID())]),
  );

export function requestInit(s: Scenario, extra: Record<string, string>): RequestInit {
  const headers = fill({ ...s.headers, ...extra });

  if (s.body && !Object.keys(headers).some((h) => h.toLowerCase() === 'content-type'))
    headers['content-type'] = 'application/json';

  return { method: s.method, body: s.bodyFile ? Bun.file(s.bodyFile) : s.body, headers };
}

/**
 * Every server must answer each scenario's happy path identically (status, JSON body, version
 * header, full cookie, plus `expectHeaders` checked against literal values) before it is
 * timed; `compare` turns off the body or cookie part where they legitimately differ (random
 * session ids, each library's signature format), and `verify` adds checks of its own.
 */
const reference = new Map<string, string>();

export async function check(
  base: string,
  server: string,
  s: Scenario,
  extra: Record<string, string>,
) {
  const res = await fetch(`${base}${s.path}`, requestInit(s, extra));
  const text = await res.text();
  let body: unknown = text;

  try {
    body = JSON.parse(text);
  } catch {}

  if (!expected(s).includes(res.status))
    throw new Error(
      `${server} ${s.name}: expected ${s.expect}, got ${res.status}: ${text.slice(0, 300)}`,
    );

  for (const h of s.present ?? [])
    if (!res.headers.get(h)) throw new Error(`${server} ${s.name}: no ${h} header`);

  for (const [h, value] of Object.entries(s.expectHeaders ?? {}))
    if (res.headers.get(h) !== value)
      throw new Error(`${server} ${s.name}: ${h} is ${res.headers.get(h)}, expected ${value}`);

  if (s.counting) {
    const remaining = async () => {
      const r = await fetch(`${base}${s.path}`, { headers: s.headers });

      await r.arrayBuffer();
      const v = r.headers.get('ratelimit-remaining') ?? r.headers.get('x-ratelimit-remaining');

      return v === null ? NaN : Number(v);
    };

    const [a, b] = [await remaining(), await remaining()];

    if (!(b < a))
      throw new Error(`${server} ${s.name}: rate limit isn't counting (remaining ${a} then ${b})`);
  }

  try {
    await s.verify?.(res, text, base);
  } catch (error) {
    throw new Error(`${server} ${s.name}: ${error instanceof Error ? error.message : error}`, {
      cause: error,
    });
  }

  const cookies = res.headers.getSetCookie();
  const shape = JSON.stringify({
    // The status was checked against the allowed set above; servers answering different
    // allowed statuses (200 or 204 to a preflight) still match.
    status: expected(s).length > 1 ? expected(s) : res.status,
    body: s.compare?.body === false ? null : body,
    version: res.headers.get('x-api-version'),
    // Every cookie in full, attributes compared order- and case-insensitively (frameworks
    // order them differently), cookies in name order.
    cookie:
      s.compare?.cookie === false || cookies.length === 0
        ? null
        : cookies
            .map((c) =>
              c
                .split(';')
                .map((part) => part.trim().toLowerCase())
                .sort()
                .join('; '),
            )
            .sort(),
  });
  const ref = reference.get(s.name);

  if (ref === undefined) reference.set(s.name, shape);
  else if (ref !== shape)
    throw new Error(
      `${server} ${s.name}: response differs\n  expected ${ref}\n  got      ${shape}`,
    );
}

export async function measure(
  base: string,
  s: Scenario,
  seconds: number,
  extra: Record<string, string>,
): Promise<Measurement> {
  const url = `${base}${s.path}`;
  const ok = expected(s);

  if (oha && !s.perRequest) {
    const args = [
      '-z',
      `${seconds}s`,
      '-c',
      String(CLIENTS * CONNS),
      '--no-tui',
      '--output-format',
      'json',
      '-m',
      s.method,
    ];
    const headers = { ...s.headers, ...extra };

    if (s.body) args.push('-d', s.body);

    if (s.bodyFile) args.push('-D', s.bodyFile);

    if (
      (s.body || s.bodyFile) &&
      !Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')
    )
      args.push('-T', 'application/json');

    for (const [k, v] of Object.entries(headers)) args.push('-H', `${k}: ${v}`);

    const out = JSON.parse(await $`${oha} ${args} ${url}`.text());
    // Only expected-status responses count toward req/s; wrong statuses and connection
    // errors/timeouts are errors. "aborted due to deadline" is oha cancelling in-flight
    // requests when -z runs out, not a failure.
    const codes = (out.statusCodeDistribution ?? {}) as Record<string, number>;
    const failures = Object.entries((out.errorDistribution ?? {}) as Record<string, number>)
      .filter(([kind]) => kind !== 'aborted due to deadline')
      .reduce((n, [, count]) => n + count, 0);
    let good = 0;
    let wrong = 0;

    for (const [code, count] of Object.entries(codes))
      if (ok.includes(Number(code))) good += count;
      else wrong += count;

    const elapsed = (out.summary.total as number) || seconds;

    if (wrong + failures > 0 && process.env.DEBUG_ERRORS)
      console.log('   errors:', JSON.stringify(out.errorDistribution), JSON.stringify(codes));

    return {
      rps: good / elapsed,
      p50: out.latencyPercentiles.p50 * 1000,
      p99: out.latencyPercentiles.p99 * 1000,
      errors: wrong + failures,
    };
  }

  const headers: Record<string, string> = { ...s.headers, ...extra };

  if (s.body && !Object.keys(headers).some((h) => h.toLowerCase() === 'content-type'))
    headers['content-type'] = 'application/json';

  const body = s.bodyFile ? await Bun.file(s.bodyFile).text() : (s.body ?? '');
  const procs = Array.from({ length: CLIENTS }, () =>
    Bun.spawn(
      [
        'bun',
        `${import.meta.dir}/../load.ts`,
        url,
        s.method,
        body,
        String(CONNS),
        String(seconds),
        JSON.stringify(headers),
        ok.join(','),
      ],
      { stdout: 'pipe' },
    ),
  );
  const results = await Promise.all(
    procs.map(
      async (p) =>
        JSON.parse(await new Response(p.stdout).text()) as {
          ok: number;
          bad: number;
          sample: number[];
        },
    ),
  );
  const total = results.reduce((a, r) => a + r.ok, 0);
  const errors = results.reduce((a, r) => a + r.bad, 0);
  const lat = results.flatMap((r) => r.sample).sort((a, b) => a - b);
  const pct = (p: number) => lat[Math.min(lat.length - 1, Math.floor(lat.length * p))] ?? 0;

  return { rps: total / seconds, p50: pct(0.5), p99: pct(0.99), errors };
}

export const median = (xs: number[]) => {
  const v = [...xs].sort((a, b) => a - b);
  const mid = v.length >> 1;

  return v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
};

/** `xs` started at index `k` (wrapping), so pass k of a suite measures a different server first. */
export const rotate = <T>(xs: T[], k: number) => {
  const n = xs.length === 0 ? 0 : k % xs.length;

  return [...xs.slice(n), ...xs.slice(0, n)];
};

type Cell = { server: string; scenario: string; rps: number };

/**
 * Median req/s per server × scenario over the passes, with latencies and errors from the run
 * closest to the median and every run's req/s in `runs`.
 */
export function aggregate<R extends Cell>(rows: R[]) {
  const cells = Map.groupBy(rows, (r) => `${r.server}\u0000${r.scenario}`);

  return [...cells.values()].map((cell) => {
    const rps = median(cell.map((r) => r.rps));
    const closest = cell.reduce((a, b) => (Math.abs(b.rps - rps) < Math.abs(a.rps - rps) ? b : a));

    return { ...closest, rps, runs: cell.map((r) => Math.round(r.rps)) };
  });
}

/** A cell whose runs differ by more than 10%: the fastest above 1.1 × the slowest. */
export const isNoisy = (runs: number[]) =>
  runs.length > 1 && Math.max(...runs) > 1.1 * Math.min(...runs);

/** Lists the noisy cells and prints their count (the suite's last line before the results file). */
export function reportNoisy(rows: Array<{ server: string; scenario: string; runs: number[] }>) {
  if (rows.every((r) => r.runs.length < 2))
    return console.log('\n1 run per cell: nothing to compare for noise');

  const noisy = rows.filter((r) => isNoisy(r.runs));

  if (noisy.length > 0) console.log('\nruns differ by more than 10% (max > 1.1 × min):');

  for (const r of noisy) console.log(`  ${r.server} · ${r.scenario}: ${r.runs.join(', ')}`);

  console.log(`\n${noisy.length} of ${rows.length} cells noisy (runs: max > 1.1 × min)`);
}
