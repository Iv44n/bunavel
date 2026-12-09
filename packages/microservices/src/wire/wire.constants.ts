import type { Wire } from '../interfaces/wire-options.interface';

/** Every wire a transport can speak. */
export const WIRES: readonly Wire[] = ['native', 'nest'];

/** The wire of a server or client whose options leave `wire` out. */
export const DEFAULT_WIRE: Wire = 'native';
