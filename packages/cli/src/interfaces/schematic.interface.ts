import type { Tree } from '../utils/tree';
import type { Names } from '../utils/names';
import type { LoadedConfig } from './config.interface';

/** The `@Module({...})` arrays a generated class can be registered in. */
export type ModuleArray = 'imports' | 'controllers' | 'providers' | 'exports';

/** Ask `generate` to add a class to the nearest module, Nest-style. */
export interface Registration {
  className: string;
  /** Absolute path of the file that exports the class. */
  file: string;
  array: ModuleArray;
}

/** Everything a schematic gets. Paths are absolute. */
export interface SchematicContext {
  /** The workspace root. */
  root: string;
  /** The target project's source folder. */
  sourceRoot: string;
  /** Casings of the name argument (its last path segment). */
  names: Names;
  /** The folder files go into: `sourceRoot/<--path>/<name dirs>/<name>` (without the last part when flat). */
  dir: string;
  spec: boolean;
  flat: boolean;
  /** Pending file changes: written at the end, or printed with `--dry-run`. */
  tree: Tree;
  loaded: LoadedConfig;
  /** `--scope` for libraries, already defaulted. */
  scope: string;
}

export interface SchematicResult {
  register?: Registration[];
  /** Printed after the file list: follow-up steps the generator can't do itself. */
  notes?: string[];
}

export interface Schematic {
  name: string;
  aliases: string[];
  description: string;
  /** False for schematics whose files never get a folder of their own (decorators, mail templates). */
  folder?: boolean;
  /** Where files go when `--path` isn't given, relative to the source root. Default: the source root. */
  defaultPath?: string;
  /** App and library schematics work on the workspace, not inside a project. */
  workspace?: boolean;
  run(ctx: SchematicContext): SchematicResult | Promise<SchematicResult>;
}
