'use client';

import { type ReactNode, useState } from 'react';

export interface CodeTab {
  label: string;
  panel: ReactNode;
}

/** The file switcher in the structure section. The panels are rendered on the server. */
export function CodeTabs({ tabs }: { tabs: CodeTab[] }) {
  const [open, setOpen] = useState(0);

  return (
    <div className="overflow-hidden rounded-[20px] bg-(--h-surface)">
      <div role="group" aria-label="Choose a file" className="flex flex-wrap">
        {tabs.map((tab, i) => (
          <button
            key={tab.label}
            type="button"
            aria-pressed={open === i}
            onClick={() => setOpen(i)}
            className={`relative min-h-16 flex-[1_1_130px] cursor-pointer border-0 border-b border-solid border-(--h-line) bg-transparent px-[clamp(14px,2.6vw,40px)] text-left text-lg hover:text-(--h-ink) ${
              open === i ? 'text-(--h-ink)' : 'text-(--h-muted)'
            }`}
          >
            <span>{tab.label}</span>
            <span
              aria-hidden="true"
              className={`absolute inset-x-0 -bottom-px h-0.5 ${open === i ? 'bg-(--h-ink)' : ''}`}
            />
          </button>
        ))}
      </div>
      <div className="box-border min-h-[600px] px-[clamp(14px,2.6vw,40px)] py-[clamp(20px,3.4vw,48px)]">
        {tabs[open]?.panel}
      </div>
    </div>
  );
}
