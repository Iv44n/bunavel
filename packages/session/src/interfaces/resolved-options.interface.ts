import type { StandardSchemaV1 } from '@bunavel/core';
import type { CookieStoreMarker, SessionStore, SessionStoreFactory } from './store.interface';

/** Module options, checked and with defaults. @internal */
export interface ResolvedSessionOptions {
  store: SessionStore | SessionStoreFactory | CookieStoreMarker | undefined;
  secrets: string[];
  cookie: {
    name: string;
    maxAge: number | null;
    sameSite: 'strict' | 'lax' | 'none';
    secure: boolean;
    httpOnly: boolean;
    domain: string | undefined;
    path: string;
    partitioned: boolean;
  };
  ttl: number;
  rolling: boolean;
  saveUninitialized: boolean;
  idleTimeout: number | undefined;
  absoluteTimeout: number | undefined;
  schema: StandardSchemaV1 | undefined;
}
