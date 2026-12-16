import type { LaravelApp } from './laravel-data';

/** The muted note after an app name, such as "compiled ahead of time (AOT), experimental, ...". */
export function AppNote({ app }: { app: LaravelApp }) {
  return (
    <>
      {app.note}
      {app.aot && (
        <>
          {' '}
          <strong className="font-bold text-(--h-ink)">(AOT)</strong>, experimental, on a Bun canary
        </>
      )}
    </>
  );
}
