/** A store's `migrate` option: as given, else on everywhere but production (`NODE_ENV`). */
export function migrateByDefault(option: boolean | undefined): boolean {
  return option ?? process.env.NODE_ENV !== 'production';
}
