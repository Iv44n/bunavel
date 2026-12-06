/** Better Auth's `emailAndPassword.password` option. */
export interface BetterAuthPasswordHooks {
  hash(password: string): Promise<string>;
  verify(data: { hash: string; password: string }): Promise<boolean>;
}
