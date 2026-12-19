/**
 * The globals a session defines (the helpers, `_`, `_error`, the `context` option), and what
 * they were before, so restore() leaves globalThis as it found it. What the session declared
 * itself (`const users = ...`) stays: it lives in the same global scope as the app.
 */
export class ReplGlobals {
  private readonly saved = new Map<string, PropertyDescriptor | undefined>();

  install(values: Record<string, unknown>): void {
    for (const [name, value] of Object.entries(values)) {
      if (!this.saved.has(name))
        this.saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));

      Object.defineProperty(globalThis, name, {
        value,
        writable: true,
        configurable: true,
        enumerable: false,
      });
    }
  }

  restore(): void {
    for (const [name, before] of this.saved) {
      if (before) Object.defineProperty(globalThis, name, before);
      else Reflect.deleteProperty(globalThis, name);
    }

    this.saved.clear();
  }
}
