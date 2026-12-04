import { inject, ModuleRef, Injectable } from '@bunavel/core';
import { Context, ForbiddenException, UnauthorizedException, type RequestContext, type User } from '@bunavel/http';
import { readMeta } from '@bunavel/core/internal';
import { asUser, Authenticator, resolveUser } from './authenticator';
import type { Ability, AbilityArgs, BeforeCheck } from './types';

const POLICY = Symbol.for('bunavel:policy');

/**
 * A Laravel-style policy: each method is an ability named `<name>.<method>`,
 * called with the user and the ability's arguments. An optional `before`
 * runs first for every ability of this policy.
 *
 *   @Policy('post')
 *   export class PostPolicy {
 *     before(user: User) { if (user.role === 'admin') return true; }
 *     update(user: User, post: Post) { return post.authorId === user.id; }
 *   }
 *
 * Policies are ordinary providers (list them in a module's `providers`), so
 * they can inject services; the Gate discovers them at first use.
 */
export function Policy(name: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new Error(`@Policy('${name}'): use letters, digits, '_' or '-' (no dots)`);
  return (_target: Function, ctx: ClassDecoratorContext) => {
    ctx.metadata[POLICY] = name;
  };
}

type Check = (user: User, ...args: unknown[]) => unknown;
type Subject = RequestContext | User;

/**
 * Authorization checks: `gate.define()` for standalone abilities, @Policy
 * classes for resource abilities, `gate.before()` for global overrides
 * (e.g. super-admins). Pass a Context to use the request's user.
 */
@Injectable()
export class Gate {
  /** Discover and validate policies at boot, so a duplicate name fails startup, not the first request. */
  onApplicationBootstrap(): void {
    // Rebuild now that every provider exists, then freeze. Earlier lookups (e.g. a
    // define() in some constructor) used a provisional map that wasn't cached.
    this.bootstrapped = true;
    this.policies = undefined;
    const policies = this.policyMap();
    for (const ability of this.defined.keys()) this.assertNotPolicyAbility(ability, policies);
  }

  private readonly moduleRef = inject(ModuleRef);
  private readonly authenticator = inject(Authenticator);
  private readonly defined = new Map<string, Check>();
  private readonly befores: BeforeCheck[] = [];
  private policies: Map<string, Record<string, unknown>> | undefined;
  private bootstrapped = false;

  define<A extends Ability>(ability: A, check: (user: User, ...args: AbilityArgs<A>) => boolean | Promise<boolean>): this {
    if (this.defined.has(ability)) throw new Error(`Ability '${ability}' is already defined`);
    // Before bootstrap not every policy exists yet; onApplicationBootstrap checks those.
    if (this.bootstrapped) this.assertNotPolicyAbility(ability, this.policyMap());
    this.defined.set(ability, check as Check);
    return this;
  }

  /** Runs before every check: true allows, false denies, undefined continues. */
  before(check: BeforeCheck): this {
    this.befores.push(check);
    return this;
  }

  async allows<A extends Ability>(subject: Subject, ability: A, ...args: AbilityArgs<A>): Promise<boolean> {
    const user = await this.userOf(subject);
    return user !== undefined && (await this.check(user, ability, args));
  }

  async denies<A extends Ability>(subject: Subject, ability: A, ...args: AbilityArgs<A>): Promise<boolean> {
    return !(await this.allows(subject, ability, ...args));
  }

  /** Throws 401 when there is no user, 403 when the ability is denied. */
  async authorize<A extends Ability>(subject: Subject, ability: A, ...args: AbilityArgs<A>): Promise<void> {
    const user = await this.userOf(subject);
    if (user === undefined) throw new UnauthorizedException();
    if (!(await this.check(user, ability, args))) throw new ForbiddenException(`Not allowed to ${ability}`);
  }

  private async userOf(subject: Subject): Promise<User | undefined> {
    return subject instanceof Context ? resolveUser(subject, this.authenticator) : asUser(subject);
  }

  private async check(user: User, ability: string, args: unknown[]): Promise<boolean> {
    // Resolve the target first: an unknown ability is a bug, not a silent deny.
    const dot = ability.indexOf('.');
    const policy = dot > 0 ? this.policyMap().get(ability.slice(0, dot)) : undefined;
    const name = ability.slice(dot + 1);
    // Only methods the policy class defines: never toString, constructor, etc.
    const method = policy && !(name in Object.prototype) ? policy[name] : undefined;
    const target = typeof method === 'function' ? (method as Check).bind(policy) : this.defined.get(ability);
    if (!target || ability.endsWith('.before')) throw new Error(`Unknown ability '${ability}': define it with gate.define() or a @Policy method`);

    for (const before of this.befores) {
      const verdict = await before(user, ability);
      if (verdict === true || verdict === false) return verdict;
    }
    if (policy && typeof policy.before === 'function') {
      const verdict = await (policy.before as BeforeCheck).call(policy, user, ability);
      if (verdict === true || verdict === false) return verdict;
    }
    return (await target(user, ...args)) === true;
  }

  private assertNotPolicyAbility(ability: string, policies: Map<string, Record<string, unknown>>): void {
    const dot = ability.indexOf('.');
    if (dot > 0 && policies.has(ability.slice(0, dot))) {
      throw new Error(`Ability '${ability}' belongs to the '${ability.slice(0, dot)}' policy; add a method there instead`);
    }
  }

  private policyMap(): Map<string, Record<string, unknown>> {
    if (this.policies) return this.policies;
    const found = new Map<string, Record<string, unknown>>();
    for (const mod of this.moduleRef.container.modules) {
      for (const instance of mod.instances()) {
        if (typeof instance !== 'object' || instance === null || typeof instance.constructor !== 'function') continue;
        const name = readMeta<string>(instance.constructor, POLICY);
        if (name === undefined || found.get(name) === instance) continue;
        if (found.has(name)) throw new Error(`Two policies are named '${name}': ${found.get(name)!.constructor.name} and ${instance.constructor.name}`);
        found.set(name, instance as Record<string, unknown>);
      }
    }
    // Only cache once every provider has been constructed.
    if (this.bootstrapped) this.policies = found;
    return found;
  }
}
