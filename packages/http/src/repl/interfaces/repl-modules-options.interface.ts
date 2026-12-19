/** The REPL's `modules(options)`. */
export interface ReplModulesOptions {
  /**
   * Also list the framework's own module (BunavelCoreModule) and the providers registered
   * under plain symbol or string tokens. Default false.
   */
  internal?: boolean;
}
