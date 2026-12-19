/** One module of the app, as the REPL's `modules()` lists it. Tokens are given by name. */
export interface ReplModuleInfo {
  readonly name: string;
  /** Declared `global: true`. */
  readonly global: boolean;
  readonly imports: readonly string[];
  readonly providers: readonly string[];
  readonly controllers: readonly string[];
  /** Exported tokens and re-exported modules. */
  readonly exports: readonly string[];
}
