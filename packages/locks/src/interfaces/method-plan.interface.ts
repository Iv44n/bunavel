/** @internal What a decorated method does, captured by its wrapper. */
export interface MethodPlan {
  readonly method: string | symbol;
  /** The original method's `length`: where its trailing LockContext parameter sits. */
  readonly length: number;
  key: string | undefined;
  /** Fill the trailing `lock?: LockContext` parameter. */
  context: boolean;
  oneInstance: { ttl: number | undefined } | undefined;
  withoutOverlapping: { ttl: number | undefined } | undefined;
}

/** @internal The Locks service, as decorated methods see it. */
export interface DecoratedRunner {
  runDecorated(
    instance: object,
    plan: MethodPlan,
    original: (...args: unknown[]) => unknown,
    args: unknown[],
  ): Promise<unknown>;
}

export interface MethodDef {
  key: string | symbol;
  owner: object;
}
