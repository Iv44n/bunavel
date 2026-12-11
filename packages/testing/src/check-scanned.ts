import { type Container, isDynamicModule, tokenName } from '@bunavel/core/internal';
import type { Class } from '@bunavel/core';
import { moduleName } from './utils/module-name';

/** Throws for overrideModule()/overrideProvider() targets the scan never met (tokens; classes are warned about at close()). */
export function checkScanned(container: Container): void {
  const overrides = container.overrides!;
  const types = new Set(container.modules.map((m) => m.type));

  for (const key of overrides.modules.keys()) {
    if (container.usedOverrides.has(key)) continue;

    const name = moduleName(key);
    let hint =
      'Modules are matched by reference: pass the same class or dynamic module object the app imports';

    if (typeof key === 'function' && types.has(key as Class)) {
      hint = `The app imports a dynamic module of ${name} (like ${name}.forRoot()), not the class: pass that same object (export it from where it is created)`;
    } else if (isDynamicModule(key) && types.has(key.module)) {
      hint = `This ${name} object is not the one the app imports: each ${name}.forRoot() call creates a new module, so pass the object the app imports (export it from where it is created)`;
    }

    throw new Error(`overrideModule(${name}) matched no import. ${hint}`);
  }

  for (const token of overrides.providers.keys()) {
    if (typeof token === 'function' || container.usedOverrides.has(token)) continue;

    throw new Error(
      `overrideProvider(${tokenName(token)}) matched no provider: no module registers it. ` +
        'Is it in providers? (A module replaced with overrideModule() no longer registers its providers.)',
    );
  }
}
