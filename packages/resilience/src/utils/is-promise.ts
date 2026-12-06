export const isPromise = <T>(v: T | Promise<T>): v is Promise<T> => v instanceof Promise;
