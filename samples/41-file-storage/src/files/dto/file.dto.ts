import { z } from 'zod';

/** A flat file name: no slashes, so a name from the URL can't reach another folder. */
const FileName = z.string().regex(/^[\w-][\w.-]*$/, 'letters, digits, ".", "_" and "-" only');

export const DiskParams = z.object({ disk: z.string() });

export const FileParams = z.object({ disk: z.string(), name: FileName });

export const CopyParams = FileParams.extend({ target: z.string() });

export const PresignQuery = z.object({
  expiresIn: z.coerce.number().int().positive().max(604_800).default(3600),
});
