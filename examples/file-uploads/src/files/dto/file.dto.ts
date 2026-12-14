import { UploadedFile } from 'bunavel';
import { z } from 'zod';

/** One file per upload, in the `file` field, up to 5 MB. Quotas are checked after this. */
export const UploadFiles = { file: UploadedFile({ maxSize: '5mb' }) };

export const FileParams = z.object({ id: z.uuid() });

export const LinkBody = z.object({
  /** Seconds until the link stops working: up to seven days, one hour by default. */
  expiresIn: z.number().int().min(1).max(604_800).default(3600),
});

export const LinkParams = z.object({ token: z.string().max(1024) });
