export interface RouteTypesOptions {
  /** The file to write, e.g. 'src/api.routes.ts'. Imports in it are relative to this file. */
  outFile: string;
  /** Where the controllers' source files are (searched recursively). Default: outFile's folder. */
  srcDir?: string;
  /** What the map imports `Route` from. Default: 'bunavel/client'. */
  clientImport?: string;
}

export interface RouteTypesResult {
  /** The map's source. */
  source: string;
  /** Whether it differs from what outFile holds now (formatting and line endings aside). */
  changed: boolean;
  /**
   * What was left out, with the reason: a controller no file exports, a second version of the
   * same route, or a file that threw when imported.
   */
  skipped: string[];
}
