import { z } from 'zod';
// Shared by every server so validation cost is identical.
export const CreateUser = z.object({
  name: z.string().min(1),
  email: z.email(),
  age: z.number().int().positive(),
});
export const PORT = Number(process.env.PORT ?? 4000);

// ---- feature scenarios: auth guard, interceptor, policy, query+body validation, cookies, exception filter ----
export type BenchUser = { id: string; name: string; role: 'admin' | 'member' };
export const USERS_BY_TOKEN = new Map<string, BenchUser>([
  ['t1', { id: 'u1', name: 'Ada', role: 'member' }],
  ['t2', { id: 'u2', name: 'Grace', role: 'admin' }],
]);
export const PROJECTS = new Map<string, { id: string; ownerId: string }>([
  ['7', { id: '7', ownerId: 'u1' }],
]);
/** Bearer token → user, the same lookup in every server. */
export const userFromAuthorization = (header: string | null | undefined): BenchUser | undefined =>
  header?.startsWith('Bearer ') ? USERS_BY_TOKEN.get(header.slice(7)) : undefined;
/** The policy: owners and admins may view a project. */
export const canViewProject = (user: BenchUser, project: { ownerId: string } | undefined) =>
  project !== undefined && (project.ownerId === user.id || user.role === 'admin');
export const OrderQuery = z.object({ dryRun: z.enum(['true', 'false']).optional() });
export const Order = z.object({ sku: z.string().min(1), qty: z.number().int().positive() });
export class DomainError extends Error {
  readonly code = 'OUT_OF_STOCK';
}

/**
 * A policy class + "ability" lookup, used by the Hono, Elysia and Nest servers so every framework
 * runs a reusable policy layer (resolved once per route, called per request), like bunavel's
 * @Policy/@Can, rather than an inline function call. Raw Bun.serve stays inline as the floor.
 */
export class ProjectPolicy {
  view(user: BenchUser, project: { ownerId: string } | undefined) {
    return canViewProject(user, project);
  }
}
const policies: Record<string, object> = { project: new ProjectPolicy() };
export type AbilityCheck = (user: BenchUser, ...args: unknown[]) => boolean;
/** Resolve 'policy.method' once; the returned check is what runs per request. */
export function ability(name: string): AbilityCheck {
  const dot = name.indexOf('.');
  const policy = policies[name.slice(0, dot)] as Record<string, unknown> | undefined;
  const method = policy?.[name.slice(dot + 1)];
  if (typeof method !== 'function') throw new Error(`Unknown ability '${name}'`);
  return (user, ...args) => method.call(policy, user, ...args) === true;
}
