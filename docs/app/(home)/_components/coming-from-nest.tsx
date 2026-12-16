import type { ReactNode } from 'react';
import { Section, SectionIntro, h3 } from './ui';

const blocks = [
  'Modules, controllers and providers',
  'Guards, interceptors, exception filters and middleware',
  'Dynamic forRoot() modules, custom providers and injection scopes',
  'Test.createTestingModule() with overrides',
  'A CLI with new, generate, start and build',
];

const underneath: [string, string][] = [
  [
    'Dependencies come from inject()',
    ' instead of constructor types, so there is no reflect-metadata.',
  ],
  ['Decorators follow the TC39 standard', ' and need no compiler flags.'],
  ['Interceptors are async functions around next()', ' with no RxJS.'],
  ['Validation takes any Standard Schema library:', ' zod, valibot or arktype.'],
  ['Routes go straight to Bun.serve', ' with no Express or Fastify adapter in between.'],
  ['It only runs on Bun,', ' version 1.4.5 or later.'],
];

function ListCard({ title, bg, children }: { title: string; bg: string; children: ReactNode }) {
  return (
    <div
      className={`bv-on-dark rounded-[20px] border border-solid border-(--h-deep-line) p-[clamp(24px,2.8vw,40px)] ${bg}`}
    >
      <h3 className={`${h3} pb-7 text-2xl`}>{title}</h3>
      <ul className="m-0 list-none p-0">{children}</ul>
    </div>
  );
}

const li = 'border-t border-solid border-white/20 py-[15px]';

export function ComingFromNest() {
  return (
    <Section id="nestjs">
      <SectionIntro title="If you know NestJS, you can read this code">
        The building blocks keep their names. What changed is what sits underneath them.
      </SectionIntro>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(400px,100%),1fr))] gap-2 text-white">
        <ListCard title="What carries over" bg="bg-(--h-navy)">
          {blocks.map((text) => (
            <li key={text} className={li}>
              {text}
            </li>
          ))}
        </ListCard>
        <ListCard title="What is different" bg="bg-(--h-deep)">
          {underneath.map(([lead, rest]) => (
            <li key={lead} className={li}>
              <span className="font-semibold">{lead}</span>
              {rest}
            </li>
          ))}
        </ListCard>
      </div>
    </Section>
  );
}
