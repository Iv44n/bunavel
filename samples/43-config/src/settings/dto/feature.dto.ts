import { z } from 'zod';

export const FeatureParams = z.object({ name: z.string().min(1) });
