import Link from 'next/link';
import { highlight, samples } from './code-samples';
import { CodeTabs } from './code-tabs';
import { RouteCoil } from './route-coil';
import { CodePanel, Section, SectionIntro, h3, muted } from './ui';

const pre = 'bv-mono m-0 overflow-x-auto';

function SamplePanel({ sample }: { sample: (typeof samples)[number] }) {
  return (
    <div className="flex flex-wrap items-start gap-x-12 gap-y-7">
      <div className="flex flex-[1_1_250px] flex-col gap-2">
        <h3 className={`${h3} text-[22px]`}>{sample.tab}</h3>
        <p className={`${muted} m-0`}>{sample.text}</p>
      </div>
      <CodePanel file={sample.file} className="min-w-0 flex-[999_1_600px]">
        <pre
          tabIndex={0}
          role="region"
          aria-label={sample.file}
          className={`${pre} px-[22px] pt-5 pb-[26px] text-[13.5px] leading-[1.7]`}
        >
          <code>{highlight(sample.code)}</code>
        </pre>
      </CodePanel>
    </div>
  );
}

function StartCard() {
  return (
    <div
      id="start"
      className="flex scroll-mt-16 flex-col justify-between rounded-[20px] bg-(--h-peach)"
    >
      <div className="flex flex-1 flex-col justify-center gap-2 px-[clamp(20px,5vw,72px)] py-10">
        <CodePanel>
          <pre
            tabIndex={0}
            role="region"
            aria-label="Commands to create and start an app"
            className={`${pre} p-[26px] text-[15px] leading-[2]`}
          >
            {'bunx bunavel new my-api\ncd my-api\nbun run start:dev'}
          </pre>
        </CodePanel>
        <div className="bv-mono rounded-[18px] bg-(--h-bg) px-[26px] py-[22px] text-[15px] leading-[1.8] [overflow-wrap:anywhere]">
          <span className="text-(--h-muted)">GET http://localhost:3000/</span>
          <br />
          Hello World!
        </div>
      </div>
      <div className="flex flex-col gap-3.5 px-[clamp(20px,2.6vw,40px)] pt-7 pb-9">
        <h3 className={`${h3} text-lg`}>Three commands to a running server</h3>
        <p className={`${muted} m-0 min-h-[4.5em]`}>
          The CLI writes the project, installs it and restarts the app when a file changes.{' '}
          <Link className="bv-link text-(--h-ink)" href="/docs/overview/first-steps">
            Read first steps
          </Link>
        </p>
      </div>
    </div>
  );
}

export function Structure() {
  return (
    <Section id="code" first>
      <SectionIntro title="Structure that holds as the app grows">
        Controllers handle requests, services do the work and modules decide what is shared. It is
        all standard TypeScript, with no build step while you develop.
      </SectionIntro>
      <CodeTabs
        tabs={samples.map((sample) => ({
          label: sample.tab,
          panel: <SamplePanel sample={sample} />,
        }))}
      />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(400px,100%),1fr))] gap-2 pt-2">
        <RouteCoil />
        <StartCard />
      </div>
    </Section>
  );
}
