import type { Application } from 'bunavel';
import { ProblemDetailsFilter } from './common/filters/problem-details.filter';

/** Shared by main.ts and the tests. */
export function setupApp<T extends Application>(app: T): T {
  app.useGlobalFilters(ProblemDetailsFilter);

  return app;
}
