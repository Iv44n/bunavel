/** `commandBus.execute()` was given a command no provider handles. */
export class CommandHandlerNotFoundError extends Error {
  override readonly name = 'CommandHandlerNotFoundError';
  constructor(readonly command: string) {
    super(
      `No handler for command ${command}. Add a class decorated with ` +
        `@CommandHandler(${command}) to the providers of a module in the app`,
    );
  }
}

/** `queryBus.execute()` was given a query no provider handles. */
export class QueryHandlerNotFoundError extends Error {
  override readonly name = 'QueryHandlerNotFoundError';
  constructor(readonly query: string) {
    super(
      `No handler for query ${query}. Add a class decorated with ` +
        `@QueryHandler(${query}) to the providers of a module in the app`,
    );
  }
}
