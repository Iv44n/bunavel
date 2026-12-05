import type { Register, User } from '@bunavel/http';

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
