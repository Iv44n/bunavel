import { Injectable } from 'bunavel';
import type { ChatUser } from './interfaces/chat-user.interface';

/** A fixed token table standing in for a real session store. */
const TOKENS: Record<string, ChatUser> = {
  'alice-token': { id: 'u1', name: 'alice', role: 'member' },
  'bob-token': { id: 'u2', name: 'bob', role: 'member' },
  'admin-token': { id: 'u3', name: 'root', role: 'admin' },
};

@Injectable()
export class UsersService {
  findByToken(token: string | null | undefined): ChatUser | undefined {
    return token ? TOKENS[token] : undefined;
  }
}
