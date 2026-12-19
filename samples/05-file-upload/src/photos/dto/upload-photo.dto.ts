import { UploadedFile, UploadedFiles } from 'bunavel';
import { z } from 'zod';

/** One required image, at most 1 MB, by type and by extension. */
export const PhotoFiles = {
  photo: UploadedFile({
    maxSize: '1mb',
    types: ['image/*'],
    extensions: ['.png', '.jpg', '.jpeg'],
  }),
};

/** The form's text fields, validated next to the file. `tags=a` is accepted as `['a']`. */
export const PhotoFields = z.object({
  caption: z.string().min(1).max(140),
  tags: z.array(z.string()).optional(),
});

const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg'];

/** Up to 5 images under one field, plus an optional cover. */
export const AlbumFiles = {
  photos: UploadedFiles({
    minCount: 1,
    maxCount: 5,
    maxSize: '1mb',
    types: ['image/*'],
    extensions: IMAGE_EXTENSIONS,
  }),
  cover: UploadedFile({ optional: true, types: ['image/*'], extensions: IMAGE_EXTENSIONS }),
};

export const PhotoParams = z.object({
  name: z.string().regex(/^[\w-]+\.[a-z]+$/),
});
