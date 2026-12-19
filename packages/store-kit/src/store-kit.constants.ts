import type { SqlDialectName } from './store-kit.types';

/** Every dialect name, in the order error messages list them. */
export const SQL_DIALECTS: readonly SqlDialectName[] = ['postgres', 'mysql', 'sqlite'];

/** An unquoted SQL identifier: letters, digits and `_`, not starting with a digit. */
export const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
