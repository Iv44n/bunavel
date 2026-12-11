import type { MailTemplate } from '../interfaces/mail-template.interface';
import type { ReactContent } from '../mail.types';
import { TEMPLATE } from './render.constants';

/**
 * A React Email component with its props, type-checked against the component, without JSX
 * (in a `.ts` file) or React loaded until the message is rendered:
 *
 *   mailer.send({ to, subject: 'Welcome', react: template(Welcome, { name: 'Ada' }) });
 */
export function template<P>(component: (props: P) => unknown, props: NoInfer<P>): MailTemplate<P> {
  if (typeof component !== 'function')
    throw new TypeError('template(): expected a React component (a function)');

  return Object.freeze({ [TEMPLATE]: true as const, component, props });
}

export function isReactContent(value: unknown): value is ReactContent {
  if (typeof value !== 'object' || value === null) return false;

  if (TEMPLATE in value) return true;

  return 'type' in value && 'props' in value;
}
