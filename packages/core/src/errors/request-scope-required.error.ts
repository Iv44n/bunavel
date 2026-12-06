/**
 * Thrown while resolving something request-scoped with no request in progress. During
 * boot the container catches it to mark every provider on the way up as request-scoped
 * (Nest's scope bubbling); anywhere else it explains what went wrong.
 */
export class RequestScopeRequiredError extends Error {
  constructor(readonly chain: string[]) {
    super(
      `${chain[0]} is request-scoped${chain.length > 1 ? ` (it injects ${chain.slice(1).join(' → ')})` : ''}, ` +
        'so it only exists inside a request. Inject it from a request-scoped provider or a controller, ' +
        'or resolve it with moduleRef.resolve(token, scope).',
    );
  }
}
