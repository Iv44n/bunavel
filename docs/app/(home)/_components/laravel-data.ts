// The Laravel Rust comparison, from the last round in the published results, on Laravel Cloud.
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
    rps: 1969,
    memory: 61,
    latency: [86, 208, 128, 285],
  },
  {
    name: 'bunavel',
    note: 'with plain SQL',
    ours: true,
    rps: 1976,
    memory: 97,
    latency: [57, 202, 157, 330],
  },
  {
    name: 'bunavel',
    note: 'with Drizzle ORM',
    ours: true,
    rps: 1981,
    memory: 131,
    latency: [59, 200, 252, 463],
  },
  {
    name: 'Laravel Rust',
    note: 'with its own ORM',
    ours: false,
    rps: 1460,
    memory: 183,
    latency: [58, 158, 59, 116],
  },
];
