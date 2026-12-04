import { z } from 'zod';
// Shared by every server so validation cost is identical.
export const CreateUser = z.object({ name: z.string().min(1), email: z.email(), age: z.number().int().positive() });
export const PORT = Number(process.env.PORT ?? 4000);

// ---- feature scenarios: auth guard, interceptor, policy, query+body validation, cookies, exception filter ----
export type BenchUser = { id: string; name: string; role: 'admin' | 'member' };
export const USERS_BY_TOKEN = new Map<string, BenchUser>([
  ['t1', { id: 'u1', name: 'Ada', role: 'member' }],
  ['t2', { id: 'u2', name: 'Grace', role: 'admin' }],
]);
export const PROJECTS = new Map<string, { id: string; ownerId: string }>([['7', { id: '7', ownerId: 'u1' }]]);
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
