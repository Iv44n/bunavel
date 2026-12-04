import { z } from 'zod';
// Shared by every server so validation cost is identical.
export const CreateUser = z.object({ name: z.string().min(1), email: z.email(), age: z.number().int().positive() });
export const PORT = Number(process.env.PORT ?? 4000);
