import { join } from 'node:path';
import type { Application } from 'bunavel';

// Resolve from this file, not the working directory, so the app runs from any folder.
export const PUBLIC_DIR = join(import.meta.dir, '..', 'public');
export const DOWNLOADS_DIR = join(import.meta.dir, '..', 'downloads');

/** Shared by main.ts and the tests, so both serve the same files. */
export function setupApp<T extends Application>(app: T): T {
  // The site at the root: any GET no route claims. index.html answers `/`.
  app.useStaticAssets(PUBLIC_DIR);
  // A second folder under its own prefix.
  app.useStaticAssets(DOWNLOADS_DIR, { prefix: '/downloads' });

  return app;
}
