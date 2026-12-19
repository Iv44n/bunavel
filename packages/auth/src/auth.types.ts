import type { EnhancerContext, Register, RequestContext, User } from '@bunavel/http';

export type Awaitable<T> = T | Promise<T>;

/**
 * The context a guard runs with, on any transport: an HTTP route's Context, a resolver's
 * GqlExecutionContext, a gateway message's WsContext or a microservice message's RpcContext.
 * Each holds its own `user` and `state`, and the Gate resolves the user from any of them.
 */
export type AuthContext = RequestContext | EnhancerContext;

export type Subject = AuthContext | User;

/**
 * Abilities are typed from the app's Register, when provided:
 *
 *   declare module 'bunavel' {
 *     interface Register {
 *       user: AppUser;
 *       policies: { post: PostPolicy };              // → 'post.update', 'post.delete', ...
 *       abilities: { 'dashboard.view': [] };         // → gate.define('dashboard.view', ...)
 *       roles: 'admin' | 'user';                      // → @Roles('admin')
 *     }
 *   }
 *
 * Without it, abilities are plain strings and arguments are unknown[].
 */
type Policies = Register extends { policies: infer P } ? P : {};

/** Role names from `Register['roles']` (e.g. `'admin' | 'user'`), or `string`. */
export type Role = Register extends { roles: infer R extends string } ? R : string;
type Defined = Register extends { abilities: infer A } ? A : {};

type PolicyMethods<T> = {
  [K in keyof T & string]: K extends 'before'
    ? never
    : T[K] extends (...args: never[]) => unknown
      ? K
      : never;
}[keyof T & string];

type RestArgs<F> = F extends (user: never, ...args: infer A) => unknown ? A : never;

type PolicyAbility = {
  [K in keyof Policies & string]: `${K}.${PolicyMethods<Policies[K]>}`;
}[keyof Policies & string];

type PolicyAbilityMap = {
  [A in PolicyAbility]: A extends `${infer K}.${infer M}`
    ? K extends keyof Policies
      ? M extends keyof Policies[K]
        ? RestArgs<Policies[K][M]>
        : never
      : never
    : never;
};

export type AbilityMap = PolicyAbilityMap & Defined;

/** Every known ability name, or `string` when none are registered. */
export type Ability = [keyof AbilityMap] extends [never]
  ? string
  : Extract<keyof AbilityMap, string>;

/** The arguments an ability takes after the user (e.g. the post being updated). */
export type AbilityArgs<A extends string> = A extends keyof AbilityMap
  ? AbilityMap[A] extends unknown[]
    ? AbilityMap[A]
    : unknown[]
  : unknown[];

/** Returning true allows, false denies, undefined defers to the next check (Laravel semantics). */
export type BeforeCheck = (
  user: User,
  ability: string,
) => boolean | undefined | void | Promise<boolean | undefined | void>;

export type PermissionBody = {
  permissions: Record<string, string[]>;
  organizationId?: string;
  userId?: string;
  role?: string;
};

/**
 * Permission maps typed from your access-control statements, when registered:
 *
 *   const statement = { ...defaultStatements, project: ['create', 'update', 'delete'] } as const;
 *   declare module 'bunavel' {
 *     interface Register {
 *       permissions: typeof statement;            // organization plugin
 *       adminPermissions: typeof adminStatement;  // admin plugin
 *       session: typeof auth.$Infer.Session.session;
 *     }
 *   }
 *
 * Better Auth itself accepts any strings here; registering catches typos at compile time.
 */
type PermissionsOf<S> = { [K in keyof S]?: S[K] extends readonly (infer A)[] ? A[] : never };
export type OrgPermissions = Register extends { permissions: infer S }
  ? PermissionsOf<S>
  : Record<string, string[]>;
export type AdminPermissions = Register extends { adminPermissions: infer S }
  ? PermissionsOf<S>
  : Record<string, string[]>;
export type BetterAuthSession = Register extends { session: infer S } ? S : unknown;
