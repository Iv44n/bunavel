import { add } from './helpers';

/** Require a bearer token. Defines an `http` bearer scheme under `name` unless you defined one. */
export const ApiBearerAuth = (name = 'bearer') =>
  add({ kind: 'security', value: { [name]: [] }, bearer: true });
