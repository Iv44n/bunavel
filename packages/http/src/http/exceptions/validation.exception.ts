import { BadRequestException } from './http-exceptions';

export type ValidationIssue = {
  in: 'body' | 'query' | 'params' | 'headers' | 'files';
  path: string;
  message: string;
};

export class ValidationException extends BadRequestException {
  constructor(readonly issues: ValidationIssue[]) {
    super({ message: 'Validation failed', issues });
  }
}
