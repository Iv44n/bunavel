/** Config files, in lookup order. The first one found in a folder wins. */
export const CONFIG_FILES = ['bunavel.config.ts', 'bunavel.config.js', 'bunavel.json'] as const;

export const DEFAULT_SOURCE_ROOT = 'src';
export const DEFAULT_ENTRY_FILE = 'main';
export const DEFAULT_OUTDIR = 'dist';
export const DEFAULT_LIBRARY_SCOPE = '@app';
export const APPS_DIR = 'apps';
export const LIBS_DIR = 'libs';

/** Extensions tried, in order, for an entry file given without one. */
export const ENTRY_EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs'] as const;

export const MODULE_SUFFIX = '.module.ts';

export const PACKAGE_MANAGERS = ['bun', 'npm', 'pnpm', 'yarn'] as const;
export type PackageManager = (typeof PACKAGE_MANAGERS)[number];

/**
 * Targets accepted by `build --target`: `bun`, or a compile target exactly as Bun's
 * `CompileTarget` type spells them: `bun-<os>-<arch>[-baseline|-modern][-glibc|-musl]`.
 */
export const BUILD_TARGET =
  /^bun(-(darwin-(x64|arm64)(-(baseline|modern))?|linux-(x64|arm64)(-(baseline|modern))?(-(glibc|musl))?|windows-(x64(-(baseline|modern))?|arm64)))?$/;

/** For error messages: the main compile targets. */
export const BUILD_TARGET_EXAMPLES =
  'bun-linux-x64, bun-linux-arm64, bun-linux-x64-musl, bun-linux-arm64-musl, bun-darwin-x64, ' +
  'bun-darwin-arm64, bun-windows-x64, bun-windows-arm64 (x64 targets also take -baseline or -modern)';

/**
 * Imports bunavel packages make lazily that their package.json doesn't declare (alternatives to a
 * declared optional peer). `build` externalizes them, like optional peers, when they don't resolve.
 */
export const UNDECLARED_LAZY_IMPORTS: Record<string, string[]> = {
  '@bunavel/mail': ['@react-email/render'],
};

/**
 * Versions written into new projects next to `bunavel` (whose own version is the framework's).
 * No TypeScript: `bun check` type-checks without it. Caret ranges of the versions the framework
 * is tested with, so a new project installs the same majors (`latest` could jump one).
 */
export const NEW_PROJECT_DEPENDENCIES = { zod: '^4.6.7' } as const;
export const NEW_PROJECT_DEV_DEPENDENCIES = { '@types/bun': '^1.4.5' } as const;

/** The compiler options every generated project shares (TC39 decorators: no experimentalDecorators). */
export const COMPILER_OPTIONS = {
  target: 'ESNext',
  lib: ['ESNext', 'esnext.decorators'],
  module: 'Preserve',
  moduleResolution: 'bundler',
  strict: true,
  noUncheckedIndexedAccess: true,
  skipLibCheck: true,
  noEmit: true,
  jsx: 'react-jsx',
  types: ['bun'],
} as const;
