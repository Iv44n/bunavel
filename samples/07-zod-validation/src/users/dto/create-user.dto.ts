import { z } from 'zod';

export const CreateUserDto = z
  .object({
    // Transforms run as part of validation: the handler sees the trimmed, lowercased value.
    email: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.email({ error: 'Enter a valid email address' })),
    name: z.string().trim().min(2, { error: 'Name must be at least 2 characters' }),
    password: z.string().min(8, { error: 'Password must be at least 8 characters' }),
    confirmPassword: z.string(),
    // An ISO date string in, a Date out.
    birthday: z.iso.date().transform((value) => new Date(value)),
    role: z.enum(['member', 'admin']).default('member'),
    tags: z.array(z.string().min(1)).max(5).default([]),
  })
  // A rule across fields, reported on the field it is about.
  .refine((user) => user.password === user.confirmPassword, {
    error: 'Passwords do not match',
    path: ['confirmPassword'],
  })
  // The output type has no confirmPassword: the service never sees it.
  .transform(({ confirmPassword: _confirm, ...user }) => user);

export type CreateUserDto = z.output<typeof CreateUserDto>;
