/** Anything that answers a Request in-process: an app from `Bunavel.create()` or `compile()`. */
export interface RequestHandler {
  handle(request: Request): Promise<Response>;
}
