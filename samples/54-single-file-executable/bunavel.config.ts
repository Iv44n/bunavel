import { defineConfig } from 'bunavel/cli';

// The CLI's settings. `bunavel build` reads `build`; flags on the command line win.
export default defineConfig({
  sourceRoot: 'src',
  entryFile: 'main',
  build: { minify: true },
});
