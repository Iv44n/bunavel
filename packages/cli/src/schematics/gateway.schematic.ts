import type { Schematic } from '../interfaces/schematic.interface';
import { providerSpec, register, writeWithSpec } from './schematic.utils';

export const gatewaySchematic: Schematic = {
  name: 'gateway',
  aliases: ['ga'],
  description: 'A WebSocket gateway on Bun.serve websockets, added to the nearest module',
  run(ctx) {
    const { kebab, pascal } = ctx.names;
    const className = `${pascal}Gateway`;
    const path = writeWithSpec(
      ctx,
      'gateway',
      `import { SubscribeMessage, WebSocketGateway, type WsCtx } from 'bunavel/ws';

// Under /ws/, so it never collides with a controller of the same name.
@WebSocketGateway('/ws/${kebab}')
export class ${className} {
  @SubscribeMessage('message')
  handleMessage(ctx: WsCtx) {
    return { echo: ctx.data };
  }
}
`,
      providerSpec(className, `${kebab}.gateway`),
    );

    return { register: [register(className, path, 'providers')] };
  },
};
