import { InjectionToken } from 'bunavel';
import type { FilesOptions } from './interfaces/files-options.interface';

export const FILES_OPTIONS = new InjectionToken<FilesOptions>('FilesOptions');
