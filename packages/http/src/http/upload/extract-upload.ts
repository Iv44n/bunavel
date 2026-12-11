import { BadRequestException, PayloadTooLargeException } from '../exceptions/http-exceptions';
import { ValidationException, type ValidationIssue } from '../exceptions/validation.exception';
import { extensionOf } from './random-filename';
import type { FilesSpec, RequestFormData } from './upload.interface';

export const isMultipart = (req: Request): boolean =>
  /^multipart\/form-data\s*(?:;|$)/i.test(req.headers.get('content-type') ?? '');

/** A browser sends an empty file input as a nameless, empty part: treat it as no file. */
const isEmptyPart = (file: File): boolean => file.size === 0 && !file.name;

/**
 * Splits a parsed multipart body into the declared files (validated against their rules) and
 * the text fields (a repeated field becomes an array). Size and count violations answer 413;
 * a missing, unexpected or wrongly typed file answers 400 with every issue listed.
 */
export function extractUpload(
  form: RequestFormData,
  spec: FilesSpec,
): { files: Record<string, File | File[] | undefined>; fields: Record<string, unknown> } {
  // No prototype: a field named __proto__ is just a field.
  const fields: Record<string, unknown> = Object.create(null);
  const found = new Map<string, File[]>();
  const issues: ValidationIssue[] = [];

  for (const [name, value] of form) {
    const rule = Object.hasOwn(spec, name) ? spec[name] : undefined;

    if (typeof value === 'string') {
      if (rule) issues.push({ in: 'files', path: name, message: 'Expected a file' });
      else if (Object.hasOwn(fields, name)) {
        const prev = fields[name];

        fields[name] = Array.isArray(prev) ? [...prev, value] : [prev, value];
      } else fields[name] = value;

      continue;
    }

    if (isEmptyPart(value)) continue;

    if (!rule) {
      issues.push({ in: 'files', path: name, message: 'Unexpected file' });
      continue;
    }

    let list = found.get(name);

    if (!list) found.set(name, (list = []));

    if (!rule.many && list.length > 0) {
      // Several files where one is expected: a client mistake, not an oversized request.
      if (list.length === 1)
        issues.push({ in: 'files', path: name, message: 'Only one file is accepted' });

      list.push(value);
      continue;
    }

    list.push(value);

    if (rule.maxCount !== undefined && list.length > rule.maxCount) {
      throw new PayloadTooLargeException({
        message: `At most ${rule.maxCount} files are accepted in '${name}'`,
        field: name,
        maxCount: rule.maxCount,
      });
    }

    if (rule.maxSize !== undefined && value.size > rule.maxSize) {
      throw new PayloadTooLargeException({
        message: `File in '${name}' is larger than ${rule.maxSize} bytes`,
        field: name,
        maxSize: rule.maxSize,
      });
    }

    if (rule.types && !rule.types.some((t) => typeMatches(t, value.type))) {
      issues.push({
        in: 'files',
        path: name,
        message: `File type '${essence(value.type) || 'unknown'}' is not accepted (expected ${rule.types.join(', ')})`,
      });
    }

    if (rule.extensions && !rule.extensions.includes(extensionOf(value.name))) {
      issues.push({
        in: 'files',
        path: name,
        message: `File extension '${extensionOf(value.name) || 'none'}' is not accepted (expected ${rule.extensions.join(', ')})`,
      });
    }
  }

  const files: Record<string, File | File[] | undefined> = {};

  for (const name of Object.keys(spec)) {
    const rule = spec[name]!;
    const list = found.get(name) ?? [];

    if (list.length < rule.minCount || (!rule.many && !rule.optional && list.length === 0)) {
      issues.push({
        in: 'files',
        path: name,
        message: rule.many ? `At least ${rule.minCount} file(s) required` : 'File is required',
      });
    }

    files[name] = rule.many ? list : list[0];
  }

  if (issues.length > 0) throw new ValidationException(issues);

  return { files, fields };
}

const essence = (type: string): string => type.split(';', 1)[0]!.trim().toLowerCase();

function typeMatches(pattern: string, type: string): boolean {
  if (pattern === '*/*') return true;

  const actual = essence(type);

  if (actual === '') return false;

  if (pattern.endsWith('/*')) return actual.startsWith(pattern.slice(0, -1));

  return actual === pattern;
}

export const malformedMultipart = () => new BadRequestException('Malformed multipart body');
