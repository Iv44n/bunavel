export type Role = 'member' | 'admin';

export interface ChatUser {
  id: string;
  name: string;
  role: Role;
}

// Types `ctx.user` and `client.user` as a ChatUser across the app.
declare module 'bunavel' {
  interface Register {
    user: ChatUser;
  }
}
