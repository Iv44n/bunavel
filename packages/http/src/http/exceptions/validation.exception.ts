import { BadRequestException } from './http-exceptions';

export type ValidationIssue = {
  /** `args`: a GraphQL field's arguments. */
  in: 'body' | 'query' | 'params' | 'headers' | 'files' | 'args';
  path: string;
  message: string;
};

export class ValidationException extends BadRequestException {
  constructor(readonly issues: ValidationIssue[]) {
    super({ message: 'Validation failed', issues });
  }
}
