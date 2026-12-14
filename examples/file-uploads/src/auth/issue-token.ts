// `bun run token <user-id> [days]`: prints an API token for a user, valid for 30 days by default.
import { loadConfig } from '../config/app-config';
import { MAX_TOKEN_DAYS, USER_ID } from './auth.constants';
import { Tokens } from './tokens.service';

const [userId, days = '30'] = process.argv.slice(2);

if (!userId || !USER_ID.test(userId))
  throw new Error('Usage: bun run token <user-id> [days] (letters, digits, "_" and "-")');

if (!(Number(days) > 0 && Number(days) <= MAX_TOKEN_DAYS))
  throw new Error(`days must be more than 0 and at most ${MAX_TOKEN_DAYS}`);

const exp = Math.floor(Date.now() / 1000) + Number(days) * 86_400;

console.log(new Tokens(loadConfig().secret).sign({ typ: 'user', sub: userId, exp }));
