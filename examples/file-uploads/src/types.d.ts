// Types ctx.user app-wide: the user the bearer token names.
declare module 'bunavel' {
  interface Register {
    user: { id: string };
  }
}

export {};
