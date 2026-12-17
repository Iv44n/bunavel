import { AppNote } from './app-label';
import { td, th, thNote } from './benchmarks';
import { apps, resultsUrl } from './laravel-data';
import { h3, muted } from './ui';

const columns = [
  ['Median', 'at 50 per second'],
  ['p99', 'at 50 per second'],
  ['Median', 'at its own peak'],
  ['p99', 'at its own peak'],
];

export function LaravelLatency() {
  return (
    <div className="mt-2 rounded-[20px] bg-(--h-surface) px-[clamp(16px,2.6vw,40px)] py-[clamp(24px,2.8vw,40px)]">
      <h3 className={`${h3} text-[22px]`}>Response time, in milliseconds</h3>
      <p className={`${muted} m-0 max-w-[52em] pt-2 pb-5`}>
        At 50 requests per second, the plain SQL build matches Laravel Rust’s median, 57 against 58
        ms. At peak Laravel Rust answers faster, while bunavel serves about 500 more requests per
        second.
      </p>
      <div
        tabIndex={0}
        role="region"
        aria-label="Response times against Laravel Rust"
        className="overflow-x-auto"
      >
        <table className="w-full min-w-[640px] border-separate border-spacing-0 text-[15px]">
          <thead>
            <tr>
              <th scope="col" className={`${th} w-[30%] pr-4 text-left font-medium`}>
                App<span className={thNote}>&nbsp;</span>
              </th>
              {columns.map(([name, note], i) => (
                <th
                  key={i}
                  scope="col"
                  className={`${th} w-[17.5%] pr-4 pl-2 text-right font-medium`}
                >
                  {name}
                  <span className={thNote}>{note}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {apps.map((app) => (
              <tr key={`${app.name}-${app.note}`}>
                <th
                  scope="row"
                  className="border-b border-solid border-(--h-line) py-[18px] pr-4 text-left font-medium"
                >
                  {app.name}
                  <span className="mt-0.5 block text-sm font-normal text-(--h-muted)">
                    <AppNote app={app} />
                  </span>
                </th>
                {app.latency.map((v, i) => (
                  <td key={i} className={`${td} py-[18px] pr-4 pl-2 text-[21px]`}>
                    {v}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={`${muted} m-0 max-w-[62em] pt-7 text-[15px]`}>
        Runs on 16 and 17 December 2026, on Laravel Cloud, same setup as Laravel’s benchmark.
        Response times are from the last round, peak requests per second are the mean of every run,
        and memory is from two separate runs per app, measured inside each container.{' '}
        <a
          className="bv-link text-(--h-ink)"
          href="https://laravel.com/blog/laravel-rust-benchmark"
        >
          Laravel’s post
        </a>{' '}
        reports 1,774 requests per second for Laravel Rust. It averaged 1,455 in our runs, and we
        have not explained the gap. Its 179 MB of memory is close to the 183 MiB we measured.
        Laravel Cloud’s own memory metric reads higher, because it includes the nginx proxy that
        runs in every app container.{' '}
        <a className="bv-link text-(--h-ink)" href={resultsUrl}>
          See every run and how to repeat it
        </a>
      </p>
    </div>
  );
}
