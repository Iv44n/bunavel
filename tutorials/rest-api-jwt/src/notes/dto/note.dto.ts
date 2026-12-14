import { z } from 'zod';

export const CreateNoteDto = z
  .object({
    title: z.string().trim().min(1).max(200),
    body: z.string().max(10_000).default(''),
  })
  .meta({ id: 'CreateNote' });

export type CreateNoteDto = z.output<typeof CreateNoteDto>;

export const UpdateNoteDto = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    body: z.string().max(10_000).optional(),
  })
  .refine((dto) => dto.title !== undefined || dto.body !== undefined, 'Nothing to update')
  .meta({ id: 'UpdateNote' });

export type UpdateNoteDto = z.output<typeof UpdateNoteDto>;

export const NoteParams = z.object({ id: z.uuid() });

export const ListNotesQuery = z.object({
  q: z
    .string()
    .trim()
    .max(100)
    .optional()
    .transform((q) => q || undefined) // `?q=` searches nothing rather than failing
    .describe('Search in titles and bodies'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type ListNotesQuery = z.output<typeof ListNotesQuery>;

export const Note = z
  .object({
    id: z.uuid(),
    title: z.string(),
    body: z.string(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'Note' });

export const NotesPage = z
  .object({ items: z.array(Note), total: z.number().int(), limit: z.number(), offset: z.number() })
  .meta({ id: 'NotesPage' });
