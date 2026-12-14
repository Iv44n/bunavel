// Types ctx.user: the authenticator returns the client that presented the token.
declare module 'bunavel' {
  interface Register {
    user: { id: string };
  }
}

export {};
