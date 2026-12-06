export function logDestroyError(instance: object, error: unknown): void {
  console.error(
    `[bunavel] onRequestDestroy failed in ${instance.constructor?.name ?? 'provider'}:`,
    error,
  );
}
