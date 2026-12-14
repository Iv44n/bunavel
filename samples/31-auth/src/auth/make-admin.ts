// `bun run make-admin admin@example.com`: an operator grants the admin role to a user who signed up.
import { createAuth } from './auth';
import { authConfig } from './auth.config';
import { grantAdmin } from './grant-admin';

const email = process.argv[2];

if (!email) throw new Error('Usage: bun run make-admin <email>');

await grantAdmin(await createAuth(authConfig()), email);
console.log(`${email} is now an admin`);
