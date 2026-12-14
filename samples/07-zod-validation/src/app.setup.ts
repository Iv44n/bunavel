import type { Application } from 'bunavel';
import { ValidationFilter } from './common/filters/validation.filter';

/** Shared by main.ts and the tests. */
export function setupApp<T extends Application>(app: T): T {
  app.useGlobalFilters(ValidationFilter);

  return app;
}
