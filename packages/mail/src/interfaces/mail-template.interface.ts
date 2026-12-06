import type { TEMPLATE } from '../render/render.constants';

/**
 * A React element, typed structurally so this package compiles without `@types/react`:
 * any JSX element (`<Welcome name="Ada" />`) fits.
 */
export interface ReactElementLike {
  readonly type: unknown;
  readonly props: unknown;
  readonly key: string | null;
}

/** A component and its props, from `template()`; rendered when the message is. */
export interface MailTemplate<P = unknown> {
  readonly [TEMPLATE]: true;
  readonly component: (props: P) => unknown;
  readonly props: P;
}

/** Any `template()` result, whatever its props. */
export interface AnyMailTemplate {
  readonly [TEMPLATE]: true;
  readonly component: (props: never) => unknown;
  readonly props: unknown;
}
