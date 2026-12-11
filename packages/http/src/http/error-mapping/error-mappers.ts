import type { ErrorMapper } from './error-mapper.interface';

/**
 * Error mappers contributed by modules (a framework global, like `WsServer`). A provider adds
 * its mappers from its constructor, `inject(ErrorMappers).add(mapper)`, and routes use them
 * after the app's own `app.mapErrors()` mappers and before the built-in `sqlErrors()`.
 * `disableDefaultErrorMappings()` doesn't remove them: the module that added them decides
 * (e.g. `ResilienceModule.forRoot({ mapErrors: false })`).
 */
export class ErrorMappers {
  private readonly list: ErrorMapper[] = [];

  add(...mappers: ErrorMapper[]): void {
    for (const m of mappers) {
      if (typeof m !== 'function')
        throw new TypeError('ErrorMappers.add(): expected mapper functions');
    }

    this.list.push(...mappers);
  }

  /** The contributed mappers, in the order they were added. */
  all(): readonly ErrorMapper[] {
    return this.list;
  }
}
