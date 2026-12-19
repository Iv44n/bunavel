import { type ModuleRef, tokenName } from '@bunavel/core/internal';
import { BunavelCoreModule } from '../../bunavel-core.module';
import type { ReplModuleInfo } from '../interfaces/repl-module-info.interface';
import { isInternalToken } from './is-internal-token';

/** A token for display: a symbol-keyed internal token by its description, the rest by name. */
function nameOf(token: unknown): string {
  if (typeof token === 'symbol') return token.description ?? token.toString();

  if (typeof token === 'string') return token;

  return tokenName(token as Parameters<typeof tokenName>[0]);
}

/**
 * The app's modules in dependency order (imports first), with what each declares. Without
 * `internal`, the framework's own module and tokens are left out (see isInternalToken()).
 */
export function listModules(modules: readonly ModuleRef[], internal = false): ReplModuleInfo[] {
  const shown = internal ? modules : modules.filter((m) => m.type !== BunavelCoreModule);
  const tokens = (m: ModuleRef, list: Iterable<unknown>) =>
    [...list].filter((t) => internal || !isInternalToken(t, m)).map(nameOf);

  return shown.map((m) => ({
    name: m.name,
    global: m.global,
    imports: m.imports.filter((i) => internal || i.type !== BunavelCoreModule).map((i) => i.name),
    providers: tokens(m, m.records.keys()),
    controllers: m.controllers.map((c) => c.name),
    exports: [...tokens(m, m.exportedTokens), ...m.exportedModules.map((e) => e.name)],
  }));
}
