export function checkQueueName(name: unknown, where: string): asserts name is string {
  if (typeof name !== 'string' || name === '')
    throw new TypeError(`${where}: queue name must be a non-empty string, got ${String(name)}`);

  // BullMQ builds keys as prefix:name:..., and refuses ':' in queue names.
  if (name.includes(':')) throw new TypeError(`${where}: queue name "${name}" cannot contain ':'`);
}
