import { Injectable, inject } from 'bunavel';
import { AppConfig } from '../config/app.config';

/** Builds every Redis key the app uses, under the configured prefix. */
@Injectable()
export class RedisKeys {
  private readonly prefix = inject(AppConfig).REDIS_PREFIX;

  user = (id: string) => `${this.prefix}:user:${id}`;
  email = (email: string) => `${this.prefix}:email:${email}`;
  session = (tokenHash: string) => `${this.prefix}:session:${tokenHash}`;
  ticket = (ticket: string) => `${this.prefix}:ticket:${ticket}`;
  messages = (room: string) => `${this.prefix}:room:${room}:messages`;
  presence = (room: string) => `${this.prefix}:room:${room}:presence`;
  throttler = () => `${this.prefix}:throttle:`;
  /** The pub/sub channel that tells every instance a session was signed out. */
  revocations = () => `${this.prefix}:revoked`;
  /** The pub/sub channel that carries room broadcasts between instances. */
  wsChannel = () => `${this.prefix}:ws`;
}
