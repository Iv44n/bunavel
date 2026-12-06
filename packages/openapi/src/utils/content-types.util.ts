export const contentTypes = (value: string | string[] | undefined): string[] =>
  value === undefined ? ['application/json'] : Array.isArray(value) ? value : [value];
