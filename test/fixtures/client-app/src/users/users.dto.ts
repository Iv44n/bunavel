import { z } from 'zod';

/** Input and output differ: confirmPassword goes in, birthday is a string in and a Date out. */
export const CreateUser = z
  .object({
    email: z.email(),
    name: z.string().min(2),
    password: z.string().min(8),
    confirmPassword: z.string(),
    birthday: z.iso.date().transform((v) => new Date(v)),
    role: z.enum(['member', 'admin']).default('member'),
  })
  .refine((u) => u.password === u.confirmPassword, { path: ['confirmPassword'] })
  .transform(({ confirmPassword: _confirm, ...user }) => user);

export const UserParams = z.object({ id: z.coerce.number().int().positive() });

export const ListUsers = z.object({
  page: z.coerce.number().int().min(1).default(1),
  role: z.enum(['member', 'admin']).optional(),
});

export const RenameUser = z.object({ name: z.string().min(2) });
