import { registerAs } from 'bunavel/config';
import { z } from 'zod';

/** The `db` namespace: a shape of its own, mapped from DATABASE_URL and DB_POOL_MAX. */
export class DbConfig extends registerAs(
  'db',
  z.object({
    url: z.url({ protocol: /^postgres(ql)?$/ }),
    poolMax: z.coerce.number().int().positive().default(10),
  }),
  (env) => ({ url: env.DATABASE_URL, poolMax: env.DB_POOL_MAX }),
) {}
