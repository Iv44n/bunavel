/** One schema version: its statements, applied in order, forward only. A released step never changes. */
export interface MigrationStep {
  readonly version: number;
  readonly statements: readonly string[];
}
