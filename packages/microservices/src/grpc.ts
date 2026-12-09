// The gRPC transport. Importing this module registers it for `Transport.GRPC`; it uses the
// optional peers @grpc/grpc-js and @grpc/proto-loader. `createClient()` and `ClientsModule`
// return a ClientGrpc for it.
import { Transport } from './microservices.constants';
import { ClientGrpc, GrpcClientTransport } from './transports/grpc/grpc-client';
import { GrpcServerTransport } from './transports/grpc/grpc-server';
import { registerClientProxy, registerTransport } from './transports/transport-registry';

registerTransport(Transport.GRPC, {
  server: (options, logger) => new GrpcServerTransport(options.options, logger),
  client: (options) => new GrpcClientTransport(options.options, options.timeout),
});
registerClientProxy((transport, options) =>
  transport instanceof GrpcClientTransport ? new ClientGrpc(transport, options) : undefined,
);

export { GrpcServerTransport, GrpcClientTransport, ClientGrpc };
