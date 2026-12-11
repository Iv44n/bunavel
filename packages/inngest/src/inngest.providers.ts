import { Inngest } from './inngest.client';
import { INNGEST_OPTIONS } from './inngest.constants';
import { InngestMount } from './inngest.mount';
import { InngestRegistry } from './inngest.registry';
import type { InngestClientOptions } from './interfaces/inngest-client-options.interface';
import type { InngestModuleOptions } from './interfaces/inngest-module-options.interface';

function clientOptions(options: InngestModuleOptions): InngestClientOptions {
  const {
    mode: _mode,
    connect: _connect,
    path: _path,
    functions: _functions,
    serve: _serve,
    idleTimeout: _idleTimeout,
    ...rest
  } = options;

  return rest;
}

export const providers = [
  {
    provide: Inngest,
    useFactory: (o: InngestModuleOptions) => {
      if (typeof o?.id !== 'string' || o.id === '')
        throw new Error('InngestModule: `id` (your app id, e.g. "my-app") is required');

      return new Inngest(clientOptions(o));
    },
    inject: [INNGEST_OPTIONS],
  },
  InngestRegistry,
  InngestMount,
];
