import { defineConfig } from 'bunavel/cli';

export default defineConfig({
  monorepo: true,
  defaultProject: 'orders',
  projects: {
    orders: {
      type: 'app',
      root: 'apps/orders',
      sourceRoot: 'apps/orders/src',
      entryFile: 'main',
    },
    fulfillment: {
      type: 'app',
      root: 'apps/fulfillment',
      sourceRoot: 'apps/fulfillment/src',
      entryFile: 'main',
    },
    contracts: {
      type: 'library',
      root: 'libs/contracts',
      sourceRoot: 'libs/contracts/src',
    },
  },
});
