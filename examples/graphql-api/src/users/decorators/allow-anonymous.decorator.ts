import { SetMetadata } from 'bunavel';

export const ALLOW_ANONYMOUS = Symbol('allow-anonymous');

/** Lets `SessionGuard` through without a user; the viewer is still resolved when there is one. */
export const AllowAnonymous = () => SetMetadata(ALLOW_ANONYMOUS, true);
