import { join } from 'node:path';
import type { Schematic } from '../interfaces/schematic.interface';
import { resourceFiles } from './files/resource.files';
import { register } from './schematic.utils';

export const resourceSchematic: Schematic = {
  name: 'resource',
  aliases: ['res'],
  description: 'A CRUD module: controller, service, zod DTO schemas and an entity type',
  run(ctx) {
    const { kebab, pascal, singularKebab: s } = ctx.names;
    const files = resourceFiles(ctx.names);
    const at = (...parts: string[]) => join(ctx.dir, ...parts);
    const modulePath = at(`${kebab}.module.ts`);

    ctx.tree.create(modulePath, files.module);
    ctx.tree.create(at(`${kebab}.controller.ts`), files.controller);
    ctx.tree.create(at(`${kebab}.service.ts`), files.service);
    ctx.tree.create(at('dto', `create-${s}.dto.ts`), files.createDto);
    ctx.tree.create(at('dto', `update-${s}.dto.ts`), files.updateDto);
    ctx.tree.create(at('entities', `${s}.entity.ts`), files.entity);

    if (ctx.spec) {
      ctx.tree.create(at(`${kebab}.controller.spec.ts`), files.controllerSpec);
      ctx.tree.create(at(`${kebab}.service.spec.ts`), files.serviceSpec);
    }

    return { register: [register(`${pascal}Module`, modulePath, 'imports')] };
  },
};
