/** How the container runs a lifecycle hook (see LifecycleHooks.run). */
export interface HookRunOptions {
  /** Reverse construction order (shutdown hooks). */
  reverse?: boolean;
  /** A throwing hook is logged and the others still run. */
  isolate?: boolean;
  /** Every hook starts at once. */
  concurrent?: boolean;
  /** Skip instances that have this hook but haven't completed it. */
  after?: string;
  /** Only these instances (a lazily loaded module's). */
  only?: ReadonlySet<unknown>;
}
