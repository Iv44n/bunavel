/** The signed-in user, as the authenticator puts it on `ctx.user`. */
export interface AuthUser {
  id: number;
  name: string;
  email: string;
}

// Types `ctx.user` across the app.
declare module 'bunavel' {
  interface Register {
    user: AuthUser;
  }
}
