/** The signed-in user: on `ctx.user` for HTTP routes and `client.user` for a connection. */
export interface ChatUser {
  id: string;
  name: string;
}

declare module 'bunavel' {
  interface Register {
    user: ChatUser;
  }
}
