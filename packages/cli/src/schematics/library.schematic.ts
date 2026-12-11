import { join } from 'node:path';
import { APPS_DIR, LIBS_DIR } from '../cli.constants';
import type { Schematic } from '../interfaces/schematic.interface';
import { CliError } from '../utils/logger';
import { ensureMonorepo } from '../utils/monorepo';
import { addTsconfigPaths, addWorkspacePackage, writeConfig } from '../utils/workspace';
import { projectTsconfigJson } from './files/application.files';
import { providerSpec } from './schematic.utils';

/**
 * A library: a real bun workspace package (`@app/<name>`) in libs/<name>. tsconfig `paths` point
 * at its source, so apps import it with no build step, and `bun install` links it as a package.
 */
export const librarySchematic: Schematic = {
  name: 'library',
  aliases: ['lib'],
  description: 'A shared workspace package in libs/<name>, imported as @app/<name>',
  workspace: true,
  async run(ctx) {
    const { tree, loaded, names, scope } = ctx;
    const name = names.kebab;
    const { config, converted, notes: conversionNotes } = await ensureMonorepo(tree, loaded);

    if (config.projects?.[name]) throw new CliError(`A project named "${name}" already exists.`);

    const pkgName = `${scope}/${name}`;
    const libRoot = `${LIBS_DIR}/${name}`;
    const at = (...parts: string[]) => join(loaded.root, libRoot, ...parts);
    const { pascal, kebab } = names;

    tree.create(
      at('package.json'),
      JSON.stringify(
        {
          name: pkgName,
          version: '0.0.0',
          private: true,
          type: 'module',
          exports: { '.': './src/index.ts' },
        },
        null,
        2,
      ) + '\n',
    );
    tree.create(
      at('src', 'index.ts'),
      `export * from './${kebab}.module';\nexport * from './${kebab}.service';\n`,
    );
    tree.create(
      at('src', `${kebab}.module.ts`),
      `import { Module } from 'bunavel';
import { ${pascal}Service } from './${kebab}.service';

@Module({
  providers: [${pascal}Service],
  exports: [${pascal}Service],
})
export class ${pascal}Module {}
`,
    );
    tree.create(
      at('src', `${kebab}.service.ts`),
      `import { Injectable } from 'bunavel';

@Injectable()
export class ${pascal}Service {
  describe(): string {
    return '${pkgName}';
  }
}
`,
    );

    if (ctx.spec)
      tree.create(
        at('src', `${kebab}.service.spec.ts`),
        providerSpec(`${pascal}Service`, `${kebab}.service`),
      );

    tree.create(at('tsconfig.lib.json'), projectTsconfigJson());
    await addWorkspacePackage(tree, loaded.root, `${LIBS_DIR}/*`, pkgName);
    await addTsconfigPaths(tree, loaded.root, {
      [pkgName]: [`./${libRoot}/src/index.ts`],
      [`${pkgName}/*`]: [`./${libRoot}/src/*`],
    });
    config.projects = {
      ...config.projects,
      [name]: { type: 'library', root: libRoot, sourceRoot: `${libRoot}/src` },
    };

    if (scope !== '@app' && !config.libraryScope) config.libraryScope = scope;

    await writeConfig(tree, loaded, config);
    const notes = [...conversionNotes];

    if (converted)
      notes.push(`Converted to monorepo mode: the existing app moved to ${APPS_DIR}/${converted}.`);

    notes.push(
      `Import it from any app: import { ${pascal}Module } from '${pkgName}';`,
      `Run \`bun install\` to link ${pkgName} as a workspace package (tsconfig paths resolve it already).`,
    );

    return { notes };
  },
};
