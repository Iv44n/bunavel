import { CopyCommand } from './copy-command';
import { StrandDefs, StrandGroups, TailMask, rideStrands } from '@/components/strands';
import { btnPrimary, muted } from './ui';

function HeroField() {
  return (
    <svg
      viewBox="0 0 1440 1000"
      aria-hidden="true"
      className="col-start-1 row-start-1 block h-auto w-[max(1200px,min(100%,1520px))] justify-self-center"
    >
      <defs>
        <linearGradient id="bv-hero-foot" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0.84" stopColor="#fff" />
          <stop offset="0.99" stopColor="#000" />
        </linearGradient>
        <mask
          id="bv-hero-main"
          maskUnits="userSpaceOnUse"
          x="-200"
          y="0"
          width="1840"
          height="1000"
        >
          <rect x="-200" y="0" width="1840" height="1000" fill="url(#bv-hero-foot)" />
        </mask>
        <TailMask id="bv-hero-tail" />
        <StrandDefs />
      </defs>
      <g mask="url(#bv-hero-tail)">
        <StrandGroups part="tail" />
      </g>
      <g mask="url(#bv-hero-main)">
        <StrandGroups part="body" />
        <g strokeWidth="10" strokeLinecap="round" fill="none" className="motion-reduce:hidden">
          {rideStrands.map((r) => (
            <path
              key={r.d}
              d={r.d}
              pathLength={100}
              strokeDasharray="0.01 200"
              style={{ stroke: r.color }}
            >
              <animate
                attributeName="stroke-dashoffset"
                from="0"
                to="-100"
                dur={r.dur}
                begin={r.begin}
                repeatCount="indefinite"
              />
            </path>
          ))}
        </g>
      </g>
    </svg>
  );
}

export function Hero() {
  return (
    <section id="top" className="grid grid-cols-[minmax(0,1fr)] overflow-hidden">
      <HeroField />
      <div className="relative col-start-1 row-start-1 box-border flex max-w-[680px] flex-col items-center gap-6 place-self-center px-5 pt-[clamp(40px,6.5vw,96px)] text-center">
        <h1 className="m-0 max-w-[8.6em] text-[clamp(38px,4.9vw,70px)] leading-[1.08] font-normal tracking-[-0.04em] text-balance">
          Structure your Bun app without slowing it down
        </h1>
        <p className={`${muted} m-0 max-w-[26em] text-[clamp(17px,1.3vw,19px)]`}>
          bunavel gives you controllers, modules and dependency injection on Bun. Each route
          compiles to one function at boot.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <a className={btnPrimary} href="#start">
            Get started
          </a>
          <CopyCommand command="bunx bunavel new my-api" />
        </div>
      </div>
    </section>
  );
}
