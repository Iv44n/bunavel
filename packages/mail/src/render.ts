import { MailError } from './errors';

/**
 * A React element, typed structurally so this package compiles without `@types/react`:
 * any JSX element (`<Welcome name="Ada" />`) fits.
 */
export interface ReactElementLike {
  readonly type: unknown;
  readonly props: unknown;
  readonly key: string | null;
}

const TEMPLATE = Symbol.for('bunavel:mail:template');

/** A component and its props, from `template()`; rendered when the message is. */
export interface MailTemplate<P = unknown> {
  readonly [TEMPLATE]: true;
  readonly component: (props: P) => unknown;
  readonly props: P;
}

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

/** Any `template()` result, whatever its props. */
export interface AnyMailTemplate {
  readonly [TEMPLATE]: true;
  readonly component: (props: never) => unknown;
  readonly props: unknown;
}

export type ReactContent = ReactElementLike | AnyMailTemplate;

export function isReactContent(value: unknown): value is ReactContent {
  if (typeof value !== 'object' || value === null) return false;
  if (TEMPLATE in value) return true;
  return 'type' in value && 'props' in value;
}

export interface RenderOptions {
  /** Pretty-print the HTML (React Email's `pretty`). Default false. */
  pretty?: boolean;
  /** Generate the plain-text part from the HTML when `text` isn't given. Default true. */
  plainText?: boolean;
}

interface RenderModule {
  render(node: unknown, options?: { pretty?: boolean }): Promise<string>;
  toPlainText(html: string): string;
}

type CreateElement = (type: unknown, props: unknown) => unknown;
let loaded: Promise<{ render: RenderModule; createElement: CreateElement }> | undefined;

const usable = (mod: unknown): mod is RenderModule =>
  typeof (mod as Partial<RenderModule> | undefined)?.render === 'function' &&
  typeof (mod as Partial<RenderModule>).toPlainText === 'function';

/**
 * Imports React Email (and React) the first time a template is rendered. The specifiers are
 * literals inside `try`, so `bun build` bundles whichever is installed and leaves a missing
 * one as a runtime import that fails here. @ts-ignore because they're optional peers: an app
 * without them must still typecheck this file.
 */
function load(): Promise<{ render: RenderModule; createElement: CreateElement }> {
  loaded ??= (async () => {
    let createElement: CreateElement;
    try {
      // @ts-ignore optional peer dependency
      const react = (await import('react')) as { createElement: CreateElement };
      createElement = react.createElement;
    } catch (error) {
      throw missing(error);
    }
    let mod: unknown;
    // `react-email` is what React Email's docs install; it re-exports `@react-email/render`,
    // which also works on its own.
    try {
      // @ts-ignore optional peer dependency
      mod = await import('react-email');
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
    if (!usable(mod)) {
      try {
        // @ts-ignore optional peer dependency
        mod = await import('@react-email/render');
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
    }
    if (!usable(mod)) throw missing();
    return { render: mod, createElement };
  })().catch((error: unknown) => {
    loaded = undefined; // installed later (or a transient failure): try again next time
    throw error;
  });
  return loaded;
}

function isNotFound(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return (
    code === 'ERR_MODULE_NOT_FOUND' ||
    code === 'MODULE_NOT_FOUND' ||
    (error instanceof Error && /Cannot find (package|module)/.test(error.message))
  );
}

function missing(cause?: unknown): MailError {
  return new MailError(
    'Rendering `react` mail needs React Email: bun add react-email react react-dom ' +
      '(and set "jsx": "react-jsx" in tsconfig.json)',
    cause === undefined ? {} : { cause },
  );
}

/** Renders a React Email element to HTML and, unless disabled, plain text. */
export async function renderReact(
  content: ReactContent,
  options: RenderOptions = {},
): Promise<{ html: string; text: string | undefined }> {
  const { render, createElement } = await load();
  const element = TEMPLATE in content ? createElement(content.component, content.props) : content;
  const html = await render.render(element, options.pretty ? { pretty: true } : undefined);
  const text = options.plainText === false ? undefined : render.toPlainText(html);
  return { html, text };
}
