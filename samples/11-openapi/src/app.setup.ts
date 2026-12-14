import type { Application } from 'bunavel';
import { OpenApiModule } from 'bunavel/openapi';
import { openApiOptions } from './openapi.config';

/** Serves GET /openapi.json and the Scalar page at GET /docs. Call before listen(). */
export function setupApp<T extends Application>(app: T): T {
  OpenApiModule.setup(app, openApiOptions);

  return app;
}
