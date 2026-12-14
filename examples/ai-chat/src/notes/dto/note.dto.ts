import { z } from 'zod';

export const CreateNoteDto = z.object({
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(10_000),
});

export type CreateNoteDto = z.output<typeof CreateNoteDto>;

export const NoteParams = z.object({ id: z.uuid() });

export const SearchQuery = z.object({ q: z.string().trim().min(1).max(200).optional() });
