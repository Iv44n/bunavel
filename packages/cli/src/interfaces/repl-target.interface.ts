/** What `bunavel repl` runs: a script that starts the REPL itself, or a file exporting a module. */
export interface ReplTarget {
  file: string;
  /** A `repl.ts`: run as it is. Otherwise the runner imports the file and opens the REPL. */
  script: boolean;
}
