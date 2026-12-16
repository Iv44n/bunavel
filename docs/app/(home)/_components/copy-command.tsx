'use client';

import { useEffect, useRef, useState } from 'react';
import { btnSoft } from './ui';

export function CopyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  function copy() {
    navigator.clipboard?.writeText(command).then(
      () => {
        setCopied(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 1800);
      },
      () => {},
    );
  }

  return (
    <button type="button" onClick={copy} className={`${btnSoft} cursor-pointer gap-3.5 border-0`}>
      <code className="bv-mono text-sm font-normal">{command}</code>
      <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
    </button>
  );
}
