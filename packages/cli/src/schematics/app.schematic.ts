import { join } from 'node:path';
import { APPS_DIR } from '../cli.constants';
import type { Schematic } from '../interfaces/schematic.interface';
import { CliError } from '../utils/logger';
import { ensureMonorepo } from '../utils/monorepo';
import { writeConfig } from '../utils/workspace';
import * as files from './files/application.files';

export const appSchematic: Schematic = {
  name: 'app',
  aliases: ['application'],
  description: 'A new app in apps/<name>; converts a standard project to monorepo mode first',
  workspace: true,
  async run(ctx) {
    const { tree, loaded, names } = ctx;
    const name = names.kebab;
    const { config, converted, notes: conversionNotes } = await ensureMonorepo(tree, loaded);

    if (config.projects?.[name]) throw new CliError(`A project named "${name}" already exists.`);

    const appRoot = `${APPS_DIR}/${name}`;
    const at = (...parts: string[]) => join(loaded.root, appRoot, ...parts);

    tree.create(at('src', 'main.ts'), files.mainTs());
    tree.create(at('src', 'app.module.ts'), files.appModuleTs());
    tree.create(at('src', 'app.controller.ts'), files.appControllerTs());
    tree.create(at('src', 'app.service.ts'), files.appServiceTs());

    if (ctx.spec) {
      tree.create(at('src', 'app.controller.spec.ts'), files.appControllerSpecTs());
      tree.create(at('test', 'app.e2e.spec.ts'), files.appE2eSpecTs());
    }

    tree.create(at('tsconfig.app.json'), files.projectTsconfigJson());
    config.projects = {
      ...config.projects,
      [name]: { type: 'app', root: appRoot, sourceRoot: `${appRoot}/src`, entryFile: 'main' },
    };
    await writeConfig(tree, loaded, config);
    const notes = [...conversionNotes];

    if (converted)
      notes.push(
        `Converted to monorepo mode: the existing app moved to ${APPS_DIR}/${converted} and stays the default project.`,
      );

    notes.push(
      `Run it with: bunavel start ${name} --watch   (set PORT to run several apps at once)`,
    );

    return { notes };
  },
};
