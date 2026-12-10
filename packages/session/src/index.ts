export { SessionModule } from './session.module';
export { SessionManager, type SessionCookie } from './session-manager';
export { SessionMiddleware } from './session.middleware';
export { SessionService, currentSession } from './session.service';
export { SessionHandle, session } from './session';
export { SessionUpgradeGuard, upgradeSession } from './session-upgrade.guard';
export { Session } from './decorators/session.decorator';
export { SESSION_OPTIONS } from './session.constants';
export {
  MemorySessionStore,
  memoryStore,
  type MemorySessionStoreOptions,
} from './stores/memory.store';
export {
  RedisSessionStore,
  redisStore,
  type RedisSessionStoreOptions,
  type RedisSessionStoreFactoryOptions,
} from './stores/redis.store';
export {
  SqlSessionStore,
  sqlStore,
  sessionSchemaSql,
  type SqlSessionStoreOptions,
  type SqlSessionStoreFactoryOptions,
} from './stores/sql.store';
export { cookieStore, type CookieStoreOptions } from './stores/cookie.store';
export { sessionAuthenticator, login, logout, type SessionAuthOptions } from './utils/session-auth';
export { newSessionId } from './utils/session-id';
export type {
  SessionCookieOptions,
  SessionData,
  SessionModuleAsyncOptions,
  SessionModuleOptions,
  SessionRecord,
  SessionStore,
  SessionStoreFactory,
} from './interfaces';
