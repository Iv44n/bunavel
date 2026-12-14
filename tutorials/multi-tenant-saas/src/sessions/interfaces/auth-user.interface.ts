/** The signed-in user, as `ctx.user` holds it (see src/types.d.ts). */
export interface AuthUser {
  id: string;
  email: string;
  name: string;
}
