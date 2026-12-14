import { z } from 'zod';

export const ProjectParams = z.object({ orgId: z.uuid(), projectId: z.uuid() });

const ProjectName = z.string().trim().min(1).max(100);
const ProjectDescription = z.string().trim().max(2000);

export const CreateProjectBody = z.object({
  name: ProjectName,
  description: ProjectDescription.default(''),
});

// Its own schema, not CreateProjectBody.partial(): a partial keeps the default, so
// `{ "name": "x" }` would reset the description to ''.
export const UpdateProjectBody = z
  .object({ name: ProjectName.optional(), description: ProjectDescription.optional() })
  .refine((body) => body.name !== undefined || body.description !== undefined, 'Nothing to update');
