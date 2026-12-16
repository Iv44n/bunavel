import type { CSSProperties } from 'react';
import Link from 'next/link';
import { Wordmark } from '@/components/logo';
import { repoUrl } from '@/lib/shared';
import { StrandGroups, TailMask } from '@/components/strands';
import { btn, h2Base } from './ui';

const repo = repoUrl ?? 'https://github.com/faithfulojebiyi/bunavel';

const columns: { title: string; links: [string, string][] }[] = [
  {
    title: 'Tutorials',
    links: [
      ['REST API with JWT authentication', '/docs/tutorials/rest-api-jwt'],
      ['Real-time chat backend', '/docs/tutorials/realtime-chat'],
      ['E-commerce backend', '/docs/tutorials/ecommerce'],
      ['Multi-tenant SaaS backend', '/docs/tutorials/multi-tenant-saas'],
      ['Payments with webhooks', '/docs/tutorials/payments-webhooks'],
      ['All fifteen', '/docs/tutorials/overview'],
    ],
  },
  {
    title: 'Framework',
    links: [
      ['Docs', '/docs'],
      ['Samples', `${repo}/tree/main/samples`],
      ['Benchmarks', '/docs/discover/benchmarks'],
      ['Packages', '/docs/discover/packages'],
      ['Blog', '/blog'],
    ],
  },
  {
    title: 'Project',
    links: [
      ['GitHub', repo],
      ['Issues', `${repo}/issues`],
      ['License', `${repo}/blob/main/LICENSE`],
    ],
  },
];

// The footer's line field: the hero's strands (drawn with <use>) in lighter colors, in either theme.
const footerColors = {
  '--h-s0': '#6FB4EC',
  '--h-s1': '#FF9A55',
  '--h-s2': '#9CD063',
  '--h-s3': '#F0789A',
} as CSSProperties;

export function Footer() {
  return (
    <footer className="px-3 pt-[clamp(88px,10vw,152px)] pb-3">
      <div className="bv-on-dark relative overflow-hidden rounded-3xl border border-solid border-(--h-deep-line) bg-(--h-deep) text-[#F5F2FA]">
        <svg
          viewBox="0 0 1440 1000"
          aria-hidden="true"
          className="absolute top-[-390px] left-[max(51%,320px)] h-auto w-[1020px] overflow-visible opacity-55"
          style={footerColors}
        >
          <defs>
            <TailMask id="bv-footer-tail" />
          </defs>
          <StrandGroups part="body" width={1.1} />
          <g mask="url(#bv-footer-tail)">
            <StrandGroups part="tail" width={1.1} />
          </g>
        </svg>
        <div className="relative mx-auto box-border flex max-w-[1276px] flex-col gap-[clamp(72px,9vw,136px)] px-[clamp(20px,4vw,56px)] pt-[clamp(40px,6vw,88px)] pb-10">
          <div className="flex flex-col items-start gap-[30px]">
            <h2 className={`${h2Base} text-[clamp(32px,3.6vw,52px)]`}>
              <span className="block text-[#BDB3CB]">Try bunavel</span>{' '}
              <span className="block">Build your first app today</span>
            </h2>
            <Link
              className={`${btn} bg-(--h-accent) text-[#211A2B]`}
              href="/docs/overview/first-steps"
            >
              Get started
            </Link>
          </div>
          <div className="flex flex-wrap justify-between gap-x-16 gap-y-12">
            <div className="flex flex-col gap-4">
              <Wordmark className="block h-[30px] w-auto" />
              <span className="text-[15px] text-[#BDB3CB]">MIT license</span>
            </div>
            <div className="flex flex-wrap gap-x-[clamp(40px,6vw,96px)] gap-y-10">
              {columns.map((col) => (
                <div key={col.title} className="flex flex-col gap-1">
                  <h3 className="m-0 mb-2 text-sm font-normal text-[#BDB3CB]">{col.title}</h3>
                  {col.links.map(([text, href]) => (
                    <Link
                      key={text}
                      href={href}
                      className="py-2 text-[15px] text-[#F5F2FA] no-underline underline-offset-4 hover:underline"
                    >
                      {text}
                    </Link>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
}
