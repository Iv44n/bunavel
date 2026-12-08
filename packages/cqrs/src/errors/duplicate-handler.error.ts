/** Boot error: two providers handle the same command (or query). */
export class DuplicateHandlerError extends Error {
  override readonly name = 'DuplicateHandlerError';
  constructor(
    readonly kind: 'command' | 'query',
    readonly type: string,
    readonly handlers: readonly string[],
  ) {
    super(
      `${kind === 'command' ? 'Command' : 'Query'} ${type} has more than one handler: ` +
        `${handlers.join(' and ')}. A ${kind} has exactly one handler; ` +
        'use events for one-to-many',
    );
  }
}
