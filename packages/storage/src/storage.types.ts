import type { S3Client, S3ListObjectsOptions } from 'bun';

/** Anything `S3Client.write()` accepts: strings, buffers, Blobs, files, Requests, Responses... */
export type StorageData = Parameters<S3Client['write']>[1];

/** `list()` takes Bun's list options, or a bare prefix string. */
export type StorageListInput = S3ListObjectsOptions | string;
