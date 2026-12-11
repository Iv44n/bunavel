import { MailError } from '../errors/mail.error';
import type { RenderOptions } from '../interfaces/render-options.interface';
import type { ReactContent } from '../mail.types';
import { TEMPLATE } from './render.constants';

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
