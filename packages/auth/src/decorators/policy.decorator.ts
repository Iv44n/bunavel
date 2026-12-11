import { POLICY } from '../auth.constants';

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
  if (!/^[A-Za-z0-9_-]+$/.test(name))
    throw new Error(`@Policy('${name}'): use letters, digits, '_' or '-' (no dots)`);

  return (_target: Function, ctx: ClassDecoratorContext) => {
    ctx.metadata[POLICY] = name;
  };
}
