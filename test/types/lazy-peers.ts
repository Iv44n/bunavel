// Typechecked by tsconfig.types.json. health, outbox and mail import some packages lazily as
// `import('<pkg>' as string)` (so an app's tsc doesn't type-check a package whose own peers are
// missing), which types them `any`. These assignments check, at compile time, that each real
// module still fits the shape the loader declares, so a change in the package can't slip past.
import type * as healthOrm from '../../packages/health/src/utils/orm-peers';
import type * as health from '../../packages/health/src/utils/peers';
import type { QueueApi } from '../../packages/mail/src/interfaces/queue-api.interface';
import type * as outbox from '../../packages/outbox/src/utils/peers';

type Loaded<F extends (...args: never[]) => Promise<unknown>> = Awaited<ReturnType<F>>;

// Through the umbrella's subpaths, which re-export each package whole.
declare const queue: typeof import('bunavel/queue');
declare const inngest: typeof import('bunavel/inngest');
declare const drizzle: typeof import('bunavel/drizzle');
declare const typeorm: typeof import('bunavel/typeorm');
declare const mongoose: typeof import('bunavel/mongoose');

export const healthQueue: Loaded<typeof health.loadQueue> = queue;
export const healthDrizzle: Loaded<typeof health.loadDrizzle> = drizzle;
export const healthTypeOrm: Loaded<typeof healthOrm.loadTypeOrm> = typeorm;
export const healthMongoose: Loaded<typeof healthOrm.loadMongoose> = mongoose;
export const outboxQueue: Loaded<typeof outbox.loadQueue> = queue;
export const outboxInngest: Loaded<typeof outbox.loadInngest> = inngest;
export const mailQueue: QueueApi = queue;
