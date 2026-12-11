import { COMPONENT_NAME } from '../openapi.constants';

export function sanitize(name: string): string {
  const clean = name.replaceAll(/[^\w.-]/g, '_');

  return COMPONENT_NAME.test(clean) ? clean : 'Schema';
}
