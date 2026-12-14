import { SetMetadata } from 'bunavel';

export const IS_PUBLIC = Symbol('public');

/** `@Public()`: the route needs no token. */
export const Public = () => SetMetadata(IS_PUBLIC, true);
