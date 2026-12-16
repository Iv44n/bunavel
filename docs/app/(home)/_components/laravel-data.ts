// The Laravel Rust comparison, from the published results (mean of runs, on Laravel Cloud).
export const resultsUrl =
  'https://github.com/faithfulojebiyi/laravel-framework-benchmarking-2026/blob/main/RESULTS.md';

export interface LaravelApp {
  name: string;
  note: string;
  aot?: boolean;
  ours: boolean;
  rps: number;
  memory: number;
  /** Median and p99 in ms, at 50 requests per second and at the app's own peak. */
  latency: [number, number, number, number];
}

export const apps: LaravelApp[] = [
  {
    name: 'bunavel',
    note: 'compiled ahead of time',
    aot: true,
    ours: true,
    rps: 1972,
    memory: 56,
    latency: [80, 205, 86, 163],
  },
  {
    name: 'bunavel',
    note: 'with plain SQL',
    ours: true,
    rps: 1979,
    memory: 206,
    latency: [52, 144, 135, 306],
  },
  {
    name: 'bunavel',
    note: 'with Drizzle ORM',
    ours: true,
    rps: 1960,
    memory: 279,
    latency: [60, 154, 282, 501],
  },
  {
    name: 'bunavel',
    note: 'with Drizzle ORM, ahead of time',
    aot: true,
    ours: true,
    rps: 1976,
    memory: 198,
    latency: [85, 211, 183, 366],
  },
  {
    name: 'Laravel Rust',
    note: 'with its own ORM',
    ours: false,
    rps: 1452,
    memory: 401,
    latency: [52, 160, 53, 108],
  },
];
