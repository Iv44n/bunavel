import { inject, ModuleRef, Injectable } from '@bunavel/core';
import { ForbiddenException, UnauthorizedException, type User } from '@bunavel/http';
import { readMeta } from '@bunavel/core/internal';
import { AUTHORIZE_USER, POLICY } from './auth.constants';
import type { Ability, AbilityArgs, BeforeCheck, Subject } from './auth.types';
import { Authenticator } from './authenticator';
import { resolveUser } from './user.resolver';
import { asUser } from './utils/as-user.util';
import { isAuthContext } from './utils/is-auth-context.util';
import { isThenable } from './utils/is-thenable.util';
import { unauthorized } from './utils/unauthorized.util';

type Check = (user: User, ...args: unknown[]) => unknown;

/**
 * Where an ability lives; computed once per ability after bootstrap. Only the instance and
 * method name are cached: methods are read at call time, so spies and patches still apply.
 */
interface Plan {
  /** The policy whose prefix matches, if any (its `before` applies even to define()'d abilities). */
  policy: Record<string, unknown> | undefined;
  /** Policy method name, or undefined when the ability comes from gate.define(). */
  method: string | undefined;
  defined: Check | undefined;
}

/**
 * Authorization checks: `gate.define()` for standalone abilities, @Policy
 * classes for resource abilities, `gate.before()` for global overrides
 * (e.g. super-admins). Pass a guard's context to use its user, on any transport (an HTTP
 * Context, a GqlExecutionContext, a WsContext, an RpcContext), or a user.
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
  private readonly plans = new Map<string, Plan>();
  private bootstrapped = false;

  define<A extends Ability>(
    ability: A,
    check: (user: User, ...args: AbilityArgs<A>) => boolean | Promise<boolean>,
  ): this {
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

  async allows<A extends Ability>(
    subject: Subject,
    ability: A,
    ...args: AbilityArgs<A>
  ): Promise<boolean> {
    const user = await this.userOf(subject);

    return user !== undefined && (await this.check(user, ability, args));
  }

  async denies<A extends Ability>(
    subject: Subject,
    ability: A,
    ...args: AbilityArgs<A>
  ): Promise<boolean> {
    return !(await this.allows(subject, ability, ...args));
  }

  /** Throws 401 when there is no user, 403 when the ability is denied. */
  async authorize<A extends Ability>(
    subject: Subject,
    ability: A,
    ...args: AbilityArgs<A>
  ): Promise<void> {
    const user = await this.userOf(subject);

    if (user === undefined)
      throw isAuthContext(subject)
        ? unauthorized(this.authenticator, subject)
        : new UnauthorizedException();

    await this[AUTHORIZE_USER](user, ability, args);
  }

  /** @internal See AUTHORIZE_USER: throws 403 when denied; a promise only if a check returned one. */
  [AUTHORIZE_USER](user: User, ability: string, args: unknown[]): void | Promise<void> {
    const allowed = this.check(user, ability, args);

    if (typeof allowed !== 'boolean') return allowed.then((ok) => deny(ok, ability));

    deny(allowed, ability);
  }

  private async userOf(subject: Subject): Promise<User | undefined> {
    return isAuthContext(subject) ? resolveUser(subject, this.authenticator) : asUser(subject);
  }

  /** Sync when every step is (befores, policy before, the check); a promise otherwise. */
  private check(user: User, ability: string, args: unknown[]): boolean | Promise<boolean> {
    const { policy, method, defined } = this.plan(ability);
    const policyBefore =
      policy && typeof policy.before === 'function' ? (policy.before as BeforeCheck) : undefined;
    const target = method !== undefined ? (policy![method] as Check) : defined!;

    if (typeof target !== 'function')
      throw new Error(
        `Unknown ability '${ability}': define it with gate.define() or a @Policy method`,
      );

    // Snapshot: a before() registered while an async check is in flight applies to later checks only.
    const befores = this.befores;
    const globalCount = befores.length;
    const count = globalCount + (policyBefore ? 1 : 0);

    // Synchronous until a step returns a thenable; then the rest continues asynchronously.
    for (let i = 0; i < count; i++) {
      const verdict =
        i < globalCount ? befores[i]!(user, ability) : policyBefore!.call(policy, user, ability);

      if (isThenable(verdict)) {
        return continueChecks(
          verdict,
          i,
          count,
          (j) =>
            j < globalCount
              ? befores[j]!(user, ability)
              : policyBefore!.call(policy, user, ability),
          () => (method !== undefined ? target.call(policy, user, ...args) : target(user, ...args)),
        );
      }

      if (verdict === true || verdict === false) return verdict;
    }

    const result =
      method !== undefined ? target.call(policy, user, ...args) : target(user, ...args);

    return isThenable(result) ? Promise.resolve(result).then((v) => v === true) : result === true;
  }

  /** Resolve an ability to its policy method or defined check; cached once every policy exists. */
  private plan(ability: string): Plan {
    const cached = this.plans.get(ability);

    if (cached) return cached;

    // Resolve the target first: an unknown ability is a bug, not a silent deny.
    const dot = ability.indexOf('.');
    const policy = dot > 0 ? this.policyMap().get(ability.slice(0, dot)) : undefined;
    const name = ability.slice(dot + 1);
    // Only methods the policy class defines: never toString, constructor, etc.
    const method = policy && !(name in Object.prototype) ? policy[name] : undefined;
    const target = typeof method === 'function' ? (method as Check) : this.defined.get(ability);

    if (!target || ability.endsWith('.before'))
      throw new Error(
        `Unknown ability '${ability}': define it with gate.define() or a @Policy method`,
      );

    const plan: Plan = {
      policy,
      method: typeof method === 'function' ? name : undefined,
      defined: typeof method === 'function' ? undefined : target,
    };

    // Policies are fixed after bootstrap and define() rejects redefinitions, so the plan can't go stale.
    if (this.bootstrapped) this.plans.set(ability, plan);

    return plan;
  }

  private assertNotPolicyAbility(
    ability: string,
    policies: Map<string, Record<string, unknown>>,
  ): void {
    const dot = ability.indexOf('.');

    if (dot > 0 && policies.has(ability.slice(0, dot))) {
      throw new Error(
        `Ability '${ability}' belongs to the '${ability.slice(0, dot)}' policy; add a method there instead`,
      );
    }
  }

  private policyMap(): Map<string, Record<string, unknown>> {
    if (this.policies) return this.policies;

    const found = new Map<string, Record<string, unknown>>();

    for (const mod of this.moduleRef.container.modules) {
      // The gate keeps one instance per policy: a request-scoped or transient one would be
      // silently missing, so it fails boot instead.
      for (const { cls, reason } of mod.nonSingletons()) {
        const name = readMeta<string>(cls, POLICY);

        if (name !== undefined) {
          throw new Error(
            `Policy '${name}' (${cls.name}) is ${reason}. Policies must be singletons: ` +
              'take the request (ctx) as an argument instead of injecting request-scoped providers',
          );
        }
      }

      for (const instance of mod.instances()) {
        if (
          typeof instance !== 'object' ||
          instance === null ||
          typeof instance.constructor !== 'function'
        )
          continue;

        const name = readMeta<string>(instance.constructor, POLICY);

        if (name === undefined || found.get(name) === instance) continue;

        if (found.has(name))
          throw new Error(
            `Two policies are named '${name}': ${found.get(name)!.constructor.name} and ${instance.constructor.name}`,
          );

        found.set(name, instance as Record<string, unknown>);
      }
    }

    // Only cache once every provider has been constructed.
    if (this.bootstrapped) this.policies = found;

    return found;
  }
}

function deny(allowed: boolean, ability: string): void {
  if (!allowed) throw new ForbiddenException(`Not allowed to ${ability}`);
}

async function continueChecks(
  pending: PromiseLike<unknown>,
  at: number,
  count: number,
  step: (i: number) => unknown,
  final: () => unknown,
): Promise<boolean> {
  let verdict = await pending;

  for (let i = at + 1; ; i++) {
    if (verdict === true || verdict === false) return verdict;

    if (i >= count) return (await final()) === true;

    verdict = await step(i);
  }
}
