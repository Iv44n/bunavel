import type { Auth } from './auth';

/**
 * Gives an existing user the `admin` role. It runs out of band, by an operator (see
 * make-admin.ts), so nobody becomes an admin by signing up with a particular email.
 */
export async function grantAdmin(auth: Auth, email: string): Promise<void> {
  const { internalAdapter } = await auth.$context;
  const found = await internalAdapter.findUserByEmail(email.trim().toLowerCase());

  if (!found) throw new Error(`No user with email ${email}`);

  await internalAdapter.updateUser(found.user.id, { role: 'admin' });
}
