import type { ReactNode } from 'react';

export const btn =
  'inline-flex min-h-11 items-center rounded-full px-5 text-[15px] font-medium no-underline transition-opacity hover:opacity-85';
export const btnPrimary = `${btn} bg-(--h-ink) text-(--h-on-ink)`;
export const btnSoft = `${btn} bg-(--h-surface) text-(--h-ink)`;

export const muted = 'text-(--h-muted) text-pretty';
export const h3 = 'm-0 leading-[1.4] font-medium tracking-[-0.01em]';
export const h2Base = 'm-0 leading-[1.15] font-normal tracking-[-0.03em] text-balance';
export const h2 = `${h2Base} text-[clamp(30px,2.9vw,42px)]`;

/** A page section, centered at the design's 1276px width. */
export function Section({
  id,
  first,
  children,
}: {
  id: string;
  first?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      className={`mx-auto box-border w-full max-w-[1276px] scroll-mt-16 px-4 ${
        first ? 'pt-[clamp(32px,4vw,64px)]' : 'pt-[clamp(88px,10vw,152px)]'
      }`}
    >
      {children}
    </section>
  );
}

/** The heading and lead paragraph that open a section, side by side on wide screens. */
export function SectionIntro({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(340px,100%),1fr))] gap-x-16 gap-y-4 px-[clamp(8px,2.6vw,40px)] pb-[clamp(36px,4.5vw,64px)]">
      <h2 className={`${h2} max-w-[13em]`}>{title}</h2>
      <p className={`${muted} m-0 max-w-[30em] text-[19px]`}>{children}</p>
    </div>
  );
}

/** A dark code panel, with an optional file name bar. */
export function CodePanel({
  file,
  children,
  className = '',
}: {
  file?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`bv-code overflow-hidden rounded-[18px] border border-(--h-deep-line) bg-(--h-code) text-[#F5F2FA] ${className}`}
    >
      {file && (
        <div className="bv-mono border-b border-(--h-code-line) px-[22px] py-3.5 text-[13px] text-[#BDB3CB]">
          {file}
        </div>
      )}
      {children}
    </div>
  );
}
