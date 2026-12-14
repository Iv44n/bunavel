export type User = { id: string; name: string; roles: string[] };

// Types `ctx.user` everywhere in the app, once the guard sets it.
declare module 'bunavel' {
  interface Register {
    user: User;
  }
}
