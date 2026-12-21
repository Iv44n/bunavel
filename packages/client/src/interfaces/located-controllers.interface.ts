import type { ControllerSource } from './controller-source.interface';

/** Where the map writer found each controller, and the files it could not import. */
export interface LocatedControllers {
  sources: Map<Function, ControllerSource>;
  /** Files that declare a wanted class name but threw when imported, with the error. */
  failed: string[];
}
