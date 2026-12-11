// bunavel.config.ts / bunavel.json: loading, validation, project resolution and rewriting.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, rewriteConfigSource } from '../packages/cli/src/config/load-config';
import { requireEntry, resolveProject } from '../packages/cli/src/config/resolve-project';
import { validateConfig } from '../packages/cli/src/config/validate-config';
import { renderConfig, toTsLiteral } from '../packages/cli/src/config/write-config';
import { REPO, runCli, tempDir } from './fixtures/cli-harness';

const { dir: base, cleanup } = tempDir('bunavel-cli-config-');
const OWN = join(REPO, 'packages', 'cli', 'src', 'config', 'index.ts');

afterAll(cleanup);

let n = 0;

function project(files: Record<string, string>): string {
  const dir = join(base, `p${n++}`);

  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }

  return dir;
}

describe('loadConfig', () => {
  test('bunavel.config.ts with defineConfig, found from a nested folder, before bun install', async () => {
    const dir = project({
      'bunavel.config.ts':
        "import { defineConfig } from 'bunavel/cli';\nexport default defineConfig({ sourceRoot: 'app', entryFile: 'server' });\n",
      'app/server.ts': '',
      'app/nested/x.ts': '',
    });
    const loaded = await loadConfig(join(dir, 'app', 'nested'));

    expect(loaded.root).toBe(dir);
    expect(loaded.config).toEqual({ sourceRoot: 'app', entryFile: 'server' });
    // No node_modules here: the import was served from the CLI's own copy, and no temp file is left.
    expect([...new Bun.Glob('.bunavel.config.*').scanSync({ cwd: dir, dot: true })]).toEqual([]);
    expect(resolveProject(loaded).entryPath).toBe(join(dir, 'app', 'server.ts'));
  });

  test('bunavel.json; type "application" means app', async () => {
    const dir = project({
      'bunavel.json': JSON.stringify({
        monorepo: true,
        defaultProject: 'api',
        projects: {
          api: {
            type: 'application',
            root: 'apps/api',
            sourceRoot: 'apps/api/src',
            entryFile: 'main',
          },
        },
      }),
    });
    const loaded = await loadConfig(dir);

    expect(loaded.config.projects!.api!.type).toBe('app');
  });

  test('no config: the nearest package.json folder with defaults', async () => {
    const dir = project({ 'package.json': '{}', 'src/main.ts': '' });
    const loaded = await loadConfig(join(dir, 'src'));

    expect(loaded).toEqual({ root: dir, config: {} });
    expect(requireEntry(resolveProject(loaded), loaded)).toBe(join(dir, 'src', 'main.ts'));
  });

  test('CommonJS configs load; require("bunavel/cli") before install is a clear error', async () => {
    const plain = project({ 'bunavel.config.js': "module.exports = { sourceRoot: 'cjs' };\n" });

    expect((await loadConfig(plain)).config).toEqual({ sourceRoot: 'cjs' });
    const req = project({
      'bunavel.config.js':
        "const { defineConfig } = require('bunavel/cli');\nmodule.exports = defineConfig({});\n",
    });

    await expect(loadConfig(req)).rejects.toThrow(
      "uses require('bunavel/cli'), which needs bunavel installed",
    );
  });

  test('only import specifiers are rewritten, not strings or comments that look alike', async () => {
    expect(
      rewriteConfigSource(
        "import { defineConfig } from 'bunavel/cli'; // not 'bunavel/cli'\nconst s = 'bunavel/cli';\nconst t = import('@bunavel/cli/config');\n",
      ),
    ).toBe(
      `import { defineConfig } from '${OWN}'; // not 'bunavel/cli'\nconst s = 'bunavel/cli';\nconst t = import('${OWN}');\n`,
    );
    const dir = project({
      'bunavel.config.ts':
        "import { defineConfig } from 'bunavel/cli';\nconst marker = 'bunavel/cli';\nexport default defineConfig({ sourceRoot: marker.replace('/', '-') });\n",
    });

    expect((await loadConfig(dir)).config).toEqual({ sourceRoot: 'bunavel-cli' });
  });

  test('relative imports in the config, and an async default export, before bun install', async () => {
    const dir = project({
      'shared.ts': "export const root = 'server';\n",
      'bunavel.config.ts':
        "import { defineConfig } from 'bunavel/cli';\nimport { root } from './shared';\nexport default Promise.resolve(defineConfig({ sourceRoot: root }));\n",
    });

    expect((await loadConfig(dir)).config).toEqual({ sourceRoot: 'server' });
  });

  test('stops at a nested project: its own package.json, not the parent config', async () => {
    const parent = project({
      'bunavel.config.ts': "export default { sourceRoot: 'src' };\n",
      'package.json': '{}',
      'tools/inner/package.json': '{}',
      'tools/inner/src/main.ts': '',
    });
    const inner = join(parent, 'tools', 'inner');

    expect(await loadConfig(join(inner, 'src'))).toEqual({ root: inner, config: {} });
    // A plain subfolder (no package.json) still uses the parent's config.
    expect((await loadConfig(join(parent, 'tools'))).root).toBe(parent);
  });

  test('a monorepo config still governs its libraries, which have a package.json of their own', async () => {
    const root = project({
      'bunavel.json': JSON.stringify({
        projects: {
          api: { type: 'app', root: 'apps/api', sourceRoot: 'apps/api/src' },
          shared: { type: 'library', root: 'libs/shared', sourceRoot: 'libs/shared/src' },
        },
      }),
      'libs/shared/package.json': '{}',
      'libs/other/package.json': '{}',
    });
    const r = await runCli(['info'], join(root, 'libs', 'shared'));

    expect(r.out).toContain(join(root, 'bunavel.json'));
    expect((await loadConfig(join(root, 'libs', 'shared', 'src'))).root).toBe(root);
    // Not one of its projects: a package of its own.
    expect((await loadConfig(join(root, 'libs', 'other'))).root).toBe(join(root, 'libs', 'other'));
  });

  test('says which config it uses from a subfolder, and warns about two configs', async () => {
    const dir = project({
      'bunavel.config.ts': "export default { sourceRoot: 'src' };\n",
      'bunavel.json': '{"sourceRoot":"other"}',
      'src/main.ts': '',
      'src/deep/x.ts': '',
    });
    const r = await runCli(['g', 'service', 'cats', '--dry-run'], join(dir, 'src', 'deep'));

    expect(r.out).toContain('Using config ../../bunavel.config.ts');
    expect(r.err).toContain('Both bunavel.config.ts and bunavel.json exist');
  });

  test('reloads a config that changed in the same process', async () => {
    const dir = project({ 'bunavel.config.ts': "export default { sourceRoot: 'a' };\n" });

    expect((await loadConfig(dir)).config.sourceRoot).toBe('a');
    await Bun.sleep(5);
    writeFileSync(join(dir, 'bunavel.config.ts'), "export default { sourceRoot: 'b' };\n");
    expect((await loadConfig(dir)).config.sourceRoot).toBe('b');
  });

  test('clear errors for broken files', async () => {
    const json = project({ 'bunavel.json': '{ nope' });

    await expect(loadConfig(json)).rejects.toThrow('bunavel.json is not valid JSON');
    const noDefault = project({ 'bunavel.config.ts': 'export const x = 1;\n' });

    await expect(loadConfig(noDefault)).rejects.toThrow('no default export');
    const throws = project({ 'bunavel.config.ts': "throw new Error('boom');\n" });

    await expect(loadConfig(throws)).rejects.toThrow("Couldn't load bunavel.config.ts: boom");
  });
});

describe('validateConfig', () => {
  const invalid = (raw: unknown) => {
    try {
      validateConfig(raw, 'bunavel.config.ts');
    } catch (error) {
      return (error as Error).message;
    }

    throw new Error('expected an error');
  };

  test('lists every problem with its path', () => {
    const message = invalid({
      sourceRot: 'src',
      entryFile: 3,
      build: { minify: 'yes', target: 'node', sourcemap: 'full' },
      projects: { api: { type: 'service', root: '../api' } },
    });

    expect(message).toContain('Invalid bunavel.config.ts:');
    expect(message).toContain('sourceRot is not a known option (did you mean "sourceRoot"?)');
    expect(message).toContain('entryFile must be a non-empty string (got 3)');
    expect(message).toContain('build.minify must be true or false (got "yes")');
    expect(message).toContain("build.target must be 'bun' or a compile target: bun-linux-x64,");
    expect(message).toContain('build.sourcemap must be one of');
    expect(message).toContain(
      "projects.api.type must be one of 'app', 'library', 'application' (got \"service\")",
    );
    expect(message).toContain('projects.api.root must be a path inside the workspace');
    expect(message).toContain('projects.api.sourceRoot is required');
  });

  test('cross-field checks', () => {
    expect(invalid({ monorepo: true })).toContain('monorepo is true but there is no projects map');
    const projects = { lib: { type: 'library', root: 'libs/lib', sourceRoot: 'libs/lib/src' } };

    expect(invalid({ defaultProject: 'api', projects })).toContain(
      'defaultProject "api" is not in projects (lib)',
    );
    expect(invalid({ defaultProject: 'lib', projects })).toContain('is a library');
    expect(invalid({ libraryScope: 'app' })).toContain("libraryScope must look like '@app'");
    expect(invalid([])).toContain('the config must be an object');
  });

  test('accepts a full config', () => {
    const config = {
      monorepo: true,
      defaultProject: 'api',
      libraryScope: '@acme',
      generateOptions: { spec: false, flat: true },
      start: { envFile: ['.env.local'] },
      build: {
        minify: true,
        sourcemap: 'linked',
        compile: true,
        bytecode: true,
        target: 'bun-linux-x64',
        external: ['x'],
        define: { DEBUG: 'false' },
      },
      projects: {
        api: {
          type: 'app',
          root: 'apps/api',
          sourceRoot: 'apps/api/src',
          entryFile: 'main',
          build: { outdir: 'out/api' },
        },
        shared: { type: 'library', root: 'libs/shared', sourceRoot: 'libs/shared/src' },
      },
    };

    expect(validateConfig(structuredClone(config), 'x')).toEqual(config as never);
  });
});

describe('resolveProject', () => {
  const loaded = {
    root: '/w',
    config: {
      defaultProject: 'api',
      build: { minify: true, outdir: 'dist' },
      projects: {
        api: { type: 'app' as const, root: 'apps/api', sourceRoot: 'apps/api/src' },
        admin: {
          type: 'app' as const,
          root: 'apps/admin',
          sourceRoot: 'apps/admin/src',
          build: { outdir: 'out' },
        },
        shared: { type: 'library' as const, root: 'libs/shared', sourceRoot: 'libs/shared/src' },
      },
    },
  };

  test('default, named, merged build options', () => {
    expect(resolveProject(loaded).name).toBe('api');
    const admin = resolveProject(loaded, 'admin');

    expect(admin.sourceRoot).toBe('/w/apps/admin/src');
    expect(admin.build).toEqual({ minify: true, outdir: 'out' });
  });
  test('errors name the projects', () => {
    expect(() => resolveProject(loaded, 'web')).toThrow(
      'There is no project "web". Projects: api, admin, shared.',
    );
    expect(() => requireEntry(resolveProject(loaded, 'shared'), loaded)).toThrow('is a library');
    expect(() => requireEntry(resolveProject(loaded, 'api'), loaded)).toThrow(
      'Entry file not found',
    );
    expect(() => resolveProject({ root: '/w', config: {} }, 'api')).toThrow(
      'standard-mode project',
    );
  });
});

describe('renderConfig', () => {
  const next = {
    monorepo: true,
    defaultProject: 'api',
    projects: { api: { type: 'app' as const, root: 'apps/api', sourceRoot: 'apps/api/src' } },
  };

  test('rewrites the defineConfig() object of a plain-data TS config, keeping the rest of the file', async () => {
    const src =
      "// my config\nimport { defineConfig } from 'bunavel/cli';\n\nexport default defineConfig({\n  sourceRoot: 'src', // the app\n  entryFile: \"main\",\n});\n";
    const dir = project({ 'bunavel.config.ts': src });
    const { content } = await renderConfig(
      { root: dir, file: join(dir, 'bunavel.config.ts'), config: {} },
      next,
    );

    expect(content).toBe(
      `// my config\nimport { defineConfig } from 'bunavel/cli';\n\nexport default defineConfig(${toTsLiteral(next)});\n`,
    );
    expect(content).toContain("    api: {\n      type: 'app',");
  });

  test('refuses a computed config and prints the object to paste', async () => {
    const dir = project({
      'bunavel.config.ts':
        "export default defineConfig({ sourceRoot: process.env.SRC ?? 'src' });\n",
    });

    await expect(
      renderConfig({ root: dir, file: join(dir, 'bunavel.config.ts'), config: {} }, next),
    ).rejects.toThrow(/computed, not plain data[\s\S]*defaultProject: 'api'/);
  });

  test('JSON is re-serialized; no file means a new bunavel.config.ts', async () => {
    const dir = project({ 'bunavel.json': '{}' });

    expect(
      (await renderConfig({ root: dir, file: join(dir, 'bunavel.json'), config: {} }, next))
        .content,
    ).toBe(JSON.stringify(next, null, 2) + '\n');
    const fresh = await renderConfig({ root: dir, config: {} }, next);

    expect(fresh.file).toBe(join(dir, 'bunavel.config.ts'));
    expect(fresh.content).toStartWith("import { defineConfig } from 'bunavel/cli';");
  });
});
