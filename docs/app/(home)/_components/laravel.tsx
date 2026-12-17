import Link from 'next/link';
import { AppNote } from './app-label';
import { LaravelLatency } from './laravel-latency';
import { apps } from './laravel-data';
import { Section, h2, h3, muted } from './ui';

function BarCard({
  title,
  text,
  color,
  value,
  max,
}: {
  title: string;
  text: string;
  color: string;
  value: (app: (typeof apps)[number]) => number;
  max: number;
}) {
  return (
    <div
      className={`flex flex-col gap-9 rounded-[20px] px-[clamp(20px,2.6vw,40px)] py-[clamp(24px,2.8vw,40px)] ${color}`}
    >
      <div className="flex flex-col gap-2">
        <h3 className={`${h3} text-[22px]`}>{title}</h3>
        <p className={`${muted} m-0`}>{text}</p>
      </div>
      <div className="flex flex-col gap-[26px]">
        {apps.map((app) => (
          <div key={`${app.name}-${app.note}`} className="flex flex-col gap-[9px]">
            <div className="flex items-baseline justify-between gap-4">
              <span>
                <span className="font-medium">{app.name}</span>{' '}
                <span className="text-[15px] text-(--h-muted)">
                  <AppNote app={app} />
                </span>
              </span>
              <span
                className={`text-2xl leading-[1.1] tracking-[-0.02em] tabular-nums ${
                  app.ours ? 'font-medium' : 'font-normal'
                }`}
              >
                {value(app).toLocaleString('en-US')}
              </span>
            </div>
            <div
              aria-hidden="true"
              className={`h-3.5 rounded-r bg-(--h-ink) ${app.ours ? '' : 'opacity-45'}`}
              style={{ width: `${((value(app) / max) * 100).toFixed(1)}%` }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

export function Laravel() {
  return (
    <Section id="laravel-rust">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(400px,100%),1fr))] gap-x-2 gap-y-5">
        <h2 className={`${h2} px-[clamp(8px,2.6vw,40px)]`}>
          <span className="block">35% more requests</span>{' '}
          <span className="block">than Laravel Rust</span>
        </h2>
        <h2 className={`${h2} px-[clamp(8px,2.6vw,40px)]`}>
          <span className="block">47% less memory</span> <span className="block">67% with AOT</span>
        </h2>
      </div>
      <p
        className={`${muted} m-0 max-w-[52em] px-[clamp(8px,2.6vw,40px)] pt-[clamp(20px,2.2vw,32px)] pb-[clamp(36px,4vw,56px)] text-[19px] text-balance`}
      >
        We ported the app from Laravel’s benchmark to bunavel and ran its k6 load test on Laravel
        Cloud, same setup as Laravel’s benchmark: one vCPU with MySQL.{' '}
        <Link
          className="bv-link text-(--h-ink)"
          href="/docs/deployment#ahead-of-time-compilation-experimental"
        >
          AOT mode
        </Link>{' '}
        is experimental and runs on a Bun canary. The plain SQL build skips an ORM; our Drizzle ORM
        builds reached 1,960 and 1,976 requests per second in the first runs.
      </p>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(400px,100%),1fr))] gap-2">
        <BarCard
          title="Peak requests per second"
          text="Higher is better. The test stops at 2,000, so it capped both bunavel builds."
          color="bg-(--h-green)"
          value={(app) => app.rps}
          max={2000}
        />
        <BarCard
          title="Peak memory, in MiB"
          text="Lower is better. The app process’s peak memory, measured inside the container. Against Laravel Rust, bunavel uses 47% less, and 67% less with AOT."
          color="bg-(--h-pink)"
          value={(app) => app.memory}
          max={183}
        />
      </div>
      <LaravelLatency />
    </Section>
  );
}
