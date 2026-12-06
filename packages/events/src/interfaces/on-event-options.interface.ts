export interface OnEventOptions {
  /** Run after the current task (`setImmediate`), so `emit()` returns first. */
  async?: boolean;
  /** Put this listener before the ones already registered. */
  prependListener?: boolean;
  /**
   * Default `true`: an error is logged with the event and `Class.method`. With
   * `false`, `emitAsync()` rejects with it. `emit()` always logs and never throws.
   */
  suppressErrors?: boolean;
}
