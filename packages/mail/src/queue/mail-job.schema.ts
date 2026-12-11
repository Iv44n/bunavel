import type { StandardSchemaV1 } from '@bunavel/core';
import { MailValidationError } from '../errors/mail-validation.error';
import type { MailJobData } from '../interfaces/mail-job.interface';
import { checkMessage } from '../message/check-message';

/** Validates job data in the worker, so a malformed job fails at once (no retries). */
export const mailJobSchema: StandardSchemaV1<MailJobData> = {
  '~standard': {
    version: 1,
    vendor: 'bunavel-mail',
    validate(value) {
      const data = value as Partial<MailJobData> | null;

      if (typeof data !== 'object' || data === null || data.v !== 1)
        return { issues: [{ message: 'not a @bunavel/mail job (expected { v: 1, ... })' }] };

      if (
        (data.unknownAt !== undefined && typeof data.unknownAt !== 'number') ||
        (data.unknownTransport !== undefined && typeof data.unknownTransport !== 'string')
      )
        return { issues: [{ message: 'unknownAt / unknownTransport: wrong type' }] };

      if (
        typeof data.idempotencyKey !== 'string' ||
        !/^[\x21-\x7e]{1,200}$/.test(data.idempotencyKey)
      )
        return {
          issues: [
            {
              message: 'idempotencyKey: 1 to 200 visible ASCII characters',
              path: ['idempotencyKey'],
            },
          ],
        };

      try {
        checkMessage(data.message, undefined);
      } catch (error) {
        if (!(error instanceof MailValidationError)) throw error;

        return { issues: error.issues.map((message) => ({ message, path: ['message'] })) };
      }

      return { value: data as MailJobData };
    },
  },
};
