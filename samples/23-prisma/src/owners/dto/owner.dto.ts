import { z } from 'zod';

export const CreateOwnerDto = z.object({ name: z.string().min(1) });

export const OwnerIdParams = z.object({ id: z.coerce.number().int().positive() });
