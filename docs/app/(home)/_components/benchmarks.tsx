import Link from 'next/link';
import { Section, SectionIntro, muted } from './ui';

// Thousands of requests per second: the HTTP routes table on /docs/discover/benchmarks. "Fastest
// setup" is the best of the six NestJS adapter and runtime columns there for each route.
const columns = [
  { name: 'bunavel', note: '' },
  { name: 'Bun.serve', note: 'by hand' },
  { name: 'Elysia', note: '' },
  { name: 'Hono', note: '' },
  { name: 'NestJS', note: 'fastest setup' },
  { name: 'NestJS', note: 'Express, Node' },
];

const rows = [
  { route: 'GET /health', what: 'text', values: [108, 111, 107, 102, 66, 43] },
  { route: 'POST /users', what: 'body checked with zod', values: [72, 76, 71, 71, 52, 31] },
  { route: 'GET /me', what: 'guard and interceptor', values: [84, 90, 83, 76, 54, 34] },
  {
    route: 'POST /orders',
    what: 'guard, interceptor, query and body',
    values: [63, 66, 59, 61, 44, 28],
  },
];

export const th =
  'border-b border-solid border-(--h-ink) pt-[18px] pb-4 align-top leading-[1.35] whitespace-nowrap';
export const thNote = 'block text-[13px] font-normal text-(--h-muted)';
export const td =
  'border-b border-solid border-(--h-line) text-right tabular-nums tracking-[-0.02em]';

export function Benchmarks() {
  return (
    <Section id="benchmarks">
      <SectionIntro
        title={
          <>
            Within 8% of <span className="whitespace-nowrap">hand-written</span> Bun.serve
          </>
        }
      >
        Thousands of requests per second, with every server on the same machine under the same load.
        Runs vary by about 10%, so read small gaps as ties.
      </SectionIntro>
      <div className="rounded-[20px] bg-(--h-surface) px-[clamp(16px,2.6vw,40px)] py-[clamp(20px,3.4vw,48px)]">
        <div tabIndex={0} role="region" aria-label="Benchmark results" className="overflow-x-auto">
          <table className="w-full min-w-[790px] border-separate border-spacing-0 text-[15px]">
            <thead>
              <tr>
                <th scope="col" className={`${th} w-[28%] pr-4 text-left font-medium`}>
                  Route<span className={thNote}>&nbsp;</span>
                </th>
                {columns.map((c, i) => (
                  <th
                    key={c.name + c.note}
                    scope="col"
                    className={`${th} w-[12%] pr-4 pl-2 text-right ${
                      i === 0 ? 'bg-(--h-blue) font-semibold' : 'font-medium'
                    }`}
                  >
                    {c.name}
                    <span className={thNote}>{c.note || ' '}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.route}>
                  <th
                    scope="row"
                    className="border-b border-solid border-(--h-line) py-5 pr-4 text-left font-normal"
                  >
                    <span className="bv-mono block text-[15px]">{row.route}</span>
                    <span className="mt-1 block text-sm text-(--h-muted)">{row.what}</span>
                  </th>
                  {row.values.map((v, i) => (
                    <td
                      key={i}
                      className={`${td} py-5 pr-4 pl-2.5 ${
                        i === 0
                          ? 'bg-(--h-blue) text-[32px] font-medium'
                          : 'text-[21px] font-normal'
                      }`}
                    >
                      {v}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className={`${muted} m-0 pt-7 text-[15px]`}>
          Median of three runs on 14 December 2026. Apple M2 Max, Bun 1.4.5, Node 24.22, 128
          connections. The fastest NestJS setup is the best of six adapter and runtime pairs.{' '}
          <Link className="bv-link text-(--h-ink)" href="/docs/discover/benchmarks">
            See every result and run them yourself
          </Link>
        </p>
      </div>
    </Section>
  );
}
