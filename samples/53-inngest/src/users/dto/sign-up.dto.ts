import { z } from 'zod';

export const SignUpSchema = z.object({ email: z.email() });

export type SignUpDto = z.output<typeof SignUpSchema>;
