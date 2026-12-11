/**
 * Markdown tables from a results file: thousands of req/s per server (p99 ms in parentheses),
 * plus bunavel ÷ a reference server and bunavel ÷ the best other framework (raw Bun.serve
 * excluded: it's the floor, not a framework).
 *
 *   bun report.ts results.json [reference] [scenario filter] [-scenario filter]
 *   bun report.ts results-features.json 'nest:fastify @node' '' 'everything'
 */
type Row = { server: string; scenario: string; rps: number; p99: number };
type Results = {
  rows: Row[];
  skipped?: Array<{ server: string; scenario: string; reason: string }>;
  failed?: Array<{ server: string; scenario?: string }>;
};

const [file = 'results.json', reference = 'nest:fastify @node', include = '', exclude = ''] =
  process.argv.slice(2);
const results = (await Bun.file(
  file.startsWith('/') ? file : `${import.meta.dir}/${file}`,
).json()) as Results;
const keep = (s: string) => (!include || s.includes(include)) && (!exclude || !s.includes(exclude));

const servers: string[] = [];
const scenarios: string[] = [];
const cell = new Map<string, Row>();

for (const r of results.rows) {
  if (!keep(r.scenario)) continue;

  if (!servers.includes(r.server)) servers.push(r.server);

  if (!scenarios.includes(r.scenario)) scenarios.push(r.scenario);

  cell.set(`${r.server}\0${r.scenario}`, r);
}

for (const s of results.skipped ?? [])
  if (keep(s.scenario) && !servers.includes(s.server)) servers.push(s.server);

const na = new Set((results.skipped ?? []).map((s) => `${s.server}\0${s.scenario}`));
const failed = new Set((results.failed ?? []).map((s) => `${s.server}\0${s.scenario}`));

const k = (rps: number) =>
  rps >= 10_000 ? Math.round(rps / 1000).toString() : (rps / 1000).toFixed(1);
const ms = (v: number) => (v >= 10 ? v.toFixed(0) : v.toFixed(1));
const ratio = (a?: Row, b?: Row) => (a && b ? `${(a.rps / b.rps).toFixed(2)}×` : '–');

const header = ['Scenario', ...servers, `bunavel ÷ ${reference}`, 'bunavel ÷ best other'];
const lines = [
  `| ${header.join(' | ')} |`,
  `| --- | ${header
    .slice(1)
    .map(() => '--:')
    .join(' | ')} |`,
];

for (const scenario of scenarios) {
  const at = (server: string) => cell.get(`${server}\0${scenario}`);
  const values = servers.map((server) => {
    const r = at(server);

    if (r) return `${k(r.rps)} (${ms(r.p99)})`;

    if (na.has(`${server}\0${scenario}`)) return 'n/a';

    return failed.has(`${server}\0${scenario}`) ? 'failed' : '–';
  });
  const others = servers
    .filter((s) => s !== 'bunavel' && !s.startsWith('raw'))
    .map(at)
    .filter((r): r is Row => r !== undefined);
  const best = others.reduce<Row | undefined>((a, b) => (!a || b.rps > a.rps ? b : a), undefined);
  const bestLabel = best ? `${ratio(at('bunavel'), best)} (${best.server})` : '–';

  lines.push(
    `| ${scenario} | ${values.join(' | ')} | ${ratio(at('bunavel'), at(reference))} | ${bestLabel} |`,
  );
}

console.log(lines.join('\n'));
