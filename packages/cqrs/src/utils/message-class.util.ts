/**
 * The class a message is routed by. Messages are class instances: a plain object, a
 * primitive or a null-prototype object has no class to look a handler up by.
 */
export function messageClassOf(message: unknown, kind: 'command' | 'query' | 'event'): Function {
  if (typeof message !== 'object' || message === null) {
    throw new TypeError(
      `Expected ${kind === 'event' ? 'an' : 'a'} ${kind} (an instance of a class), got ${message === null ? 'null' : typeof message}`,
    );
  }

  const ctor: unknown = Object.getPrototypeOf(message)?.constructor;

  if (typeof ctor !== 'function' || ctor === Object) {
    throw new TypeError(
      `${kind === 'event' ? 'An' : 'A'} ${kind} must be an instance of a class (handlers are found by class), got a plain object. ` +
        `Define a class and pass new MyClass(...)`,
    );
  }

  return ctor;
}

/** A class's name for messages, falling back for anonymous classes. */
export function nameOf(type: Function): string {
  return type.name || 'anonymous class';
}
