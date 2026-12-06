export interface ListenerOptions {
  /** Run the listener after the current task (`setImmediate`), so `emit()` returns first. */
  async?: boolean;
  /** Put the listener before the ones already registered. */
  prependListener?: boolean;
  /**
   * Default `true`: an error is logged and the listener's `emitAsync()` result is
   * `undefined`. With `false`, `emitAsync()` rejects with it (after every listener
   * settles). `emit()` always logs and never throws.
   */
  suppressErrors?: boolean;
  /** Label in error logs. Default: the function's name. */
  name?: string;
}
