import { z } from 'zod';

export const ReportParams = z.object({ name: z.string().regex(/^[a-z0-9-]+$/) });
