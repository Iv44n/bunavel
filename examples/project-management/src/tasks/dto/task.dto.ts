import { z } from 'zod';
import { Id, PageQuery } from '../../common/id.schema';

const Status = z.enum(['todo', 'doing', 'done']);
// An ISO 8601 date-time with a time zone ("2026-12-15T09:00:00Z"), as a Date.
const DueAt = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value))
  .nullable();

export { IdParams as TaskIdParams } from '../../common/id.schema';

export const CreateTaskDto = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(10_000).default(''),
  assigneeId: Id.nullable().default(null),
  dueAt: DueAt.default(null),
});

export type CreateTask = z.output<typeof CreateTaskDto>;

export const UpdateTaskDto = z
  .object({
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().max(10_000),
    status: Status,
    assigneeId: Id.nullable(),
    dueAt: DueAt,
  })
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, 'Send at least one field to change');

export type UpdateTask = z.output<typeof UpdateTaskDto>;

export const ListTasksQuery = PageQuery.extend({
  status: Status.optional(),
  assigneeId: Id.optional(),
});

export type ListTasks = z.output<typeof ListTasksQuery>;
