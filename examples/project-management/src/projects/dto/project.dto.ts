import { z } from 'zod';

export { IdParams as ProjectIdParams } from '../../common/id.schema';

export const CreateProjectDto = z.object({ name: z.string().trim().min(1).max(120) });
