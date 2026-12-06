import { add } from './helpers';

/**
 * Require a security scheme (by its name in `securitySchemes`). Several decorators mean any
 * one of them is accepted. Explicit requirements win over the `security` option's default.
 */
export const ApiSecurity = (name: string, scopes: string[] = []) =>
  add({ kind: 'security', value: { [name]: scopes } });
