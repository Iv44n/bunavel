import { SetMetadata } from '@bunavel/http';
import { IS_PUBLIC } from '../auth.constants';

/** Skip AuthGuard's login requirement for a route or controller (ctx.user is still resolved if present). */
export const Public = () => SetMetadata(IS_PUBLIC, true);
