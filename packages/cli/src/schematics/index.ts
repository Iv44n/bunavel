import type { Schematic } from '../interfaces/schematic.interface';
import { appSchematic } from './app.schematic';
import { controllerSchematic } from './controller.schematic';
import { decoratorSchematic } from './decorator.schematic';
import { filterSchematic } from './filter.schematic';
import { gatewaySchematic } from './gateway.schematic';
import { guardSchematic } from './guard.schematic';
import { healthSchematic } from './health.schematic';
import { interceptorSchematic } from './interceptor.schematic';
import { librarySchematic } from './library.schematic';
import { listenerSchematic } from './listener.schematic';
import { mailSchematic } from './mail.schematic';
import { middlewareSchematic } from './middleware.schematic';
import { moduleSchematic } from './module.schematic';
import { pipeSchematic } from './pipe.schematic';
import { processorSchematic } from './processor.schematic';
import { resourceSchematic } from './resource.schematic';
import { serviceSchematic } from './service.schematic';
import { taskSchematic } from './task.schematic';

export const SCHEMATICS: Schematic[] = [
  appSchematic,
  librarySchematic,
  moduleSchematic,
  controllerSchematic,
  serviceSchematic,
  resourceSchematic,
  guardSchematic,
  interceptorSchematic,
  pipeSchematic,
  filterSchematic,
  middlewareSchematic,
  decoratorSchematic,
  gatewaySchematic,
  processorSchematic,
  listenerSchematic,
  taskSchematic,
  healthSchematic,
  mailSchematic,
];

export function findSchematic(name: string): Schematic | undefined {
  return SCHEMATICS.find((s) => s.name === name || s.aliases.includes(name));
}
