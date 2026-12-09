import '@bunavel/core';
// Registers the host behind Bunavel.createMicroservice() and app.connectMicroservice().
import './application/install';

export { createMicroservice } from './application/install';
export { Microservice } from './application/microservice';
export { MicroserviceApplication } from './application/microservice-application';
export { Transport, NO_MESSAGE_HANDLER } from './microservices.constants';
export { MessagePattern } from './decorators/message-pattern.decorator';
export { EventPattern } from './decorators/event-pattern.decorator';
export { RpcContext } from './context/rpc.context';
export { TcpContext } from './context/tcp.context';
export { RedisContext } from './context/redis.context';
export { InProcessContext } from './context/in-process.context';
export { RmqContext } from './context/rmq.context';
export { RmqRecord, RmqRecordBuilder } from './transports/rmq/rmq-record';
export { RpcException, RpcValidationException } from './exceptions/rpc.exception';
export { RpcTimeoutError, RpcConnectionError } from './exceptions/client.errors';
export { ClientProxy } from './client/client-proxy';
export { ReplyStream } from './client/reply-stream';
export { ClientsModule, clientToken, injectClient } from './client/clients.module';
export type { ClientsModuleOptions } from './client/clients.module';
export { createClient } from './client/create-client';
export { patternToRoute } from './utils/transform-pattern';
export { encodeFrame, FrameDecoder, FrameError } from './transports/tcp/frame-decoder';
export { TcpServerTransport } from './transports/tcp/tcp-server';
export { TcpClientTransport } from './transports/tcp/tcp-client';
export { RedisServerTransport } from './transports/redis/redis-server';
export { RedisClientTransport } from './transports/redis/redis-client';
export { RedisStreamsServerTransport } from './transports/redis/streams/streams-server';
export { RedisStreamsClientTransport } from './transports/redis/streams/streams-client';
export { InProcessServerTransport } from './transports/in-process/in-process-server';
export { InProcessClientTransport } from './transports/in-process/in-process-client';
export { NatsContext } from './context/nats.context';
export { NatsRecord, NatsRecordBuilder } from './transports/nats/nats-record';
export { NatsServerTransport } from './transports/nats/nats-server';
export { NatsClientTransport } from './transports/nats/nats-client';
export type { NatsConnection, NatsHeaders, NatsMsg } from './transports/nats/nats-connection';
export type { NatsTransportOptions } from './interfaces/nats-options.interface';
export type { NatsMicroserviceOptions } from './interfaces/microservice-options.interface';
export type { NatsClientOptions } from './interfaces/client-options.interface';
export { RmqServerTransport } from './transports/rmq/rmq-server';
export { RmqClientTransport } from './transports/rmq/rmq-client';
export type { ServerLogger } from './server/microservice-server';
export type { RpcGuard, RpcInterceptor, RpcExceptionFilter } from './pipeline/pipeline.types';
export type {
  ControlPacket,
  Pattern,
  ReadPacket,
  WritePacket,
} from './interfaces/packet.interface';
export type { PatternOptions } from './interfaces/pattern-handler.interface';
export type { NoWireOptions, Wire, WireOptions } from './interfaces/wire-options.interface';
export type { BinaryCodec, Codec, TextCodec } from './interfaces/codec.interface';
export { jsonCodec } from './wire/json-codec';
export { WireOptionsError } from './wire/wire-options.error';
export type {
  MicroserviceOptions,
  MicroserviceCommonOptions,
  TcpMicroserviceOptions,
  RedisMicroserviceOptions,
  RmqMicroserviceOptions,
  CustomMicroserviceOptions,
  TcpTransportOptions,
  RedisTransportOptions,
  RedisStreamsOptions,
} from './interfaces/microservice-options.interface';
export type {
  ClientOptions,
  ClientCommonOptions,
  TcpClientOptions,
  RedisClientOptions,
  RmqClientOptions,
  CustomClientOptions,
  ClientProviderOptions,
  ClientsModuleAsyncEntry,
  SendOptions,
} from './interfaces/client-options.interface';
export type {
  InProcessTransportOptions,
  InProcessMicroserviceOptions,
  InProcessClientOptions,
} from './interfaces/in-process-options.interface';
export type {
  RmqTransportOptions,
  RmqUrl,
  RmqSocketOptions,
  RmqQueueOptions,
} from './interfaces/rmq-options.interface';
export type { AmqpChannel, AmqpMessage } from './transports/rmq/rmq-package';
export { KafkaContext } from './context/kafka.context';
export { KafkaRetriableException } from './exceptions/kafka-retriable.exception';
export { KafkaServerTransport } from './transports/kafka/kafka-server';
export { KafkaClientTransport } from './transports/kafka/kafka-client';
export type { KafkaMessage } from './transports/kafka/kafka-parser';
export type {
  KafkaTransportOptions,
  KafkaClientConfig,
  KafkaConsumerConfig,
  KafkaProducerConfig,
  KafkaRunConfig,
  KafkaSendConfig,
  KafkaParserConfig,
  KafkaRetryConfig,
  KafkaSasl,
} from './interfaces/kafka-options.interface';
export type { KafkaMicroserviceOptions } from './interfaces/microservice-options.interface';
export type { KafkaClientOptions } from './interfaces/client-options.interface';
export type { PlatformaticConsumer, PlatformaticProducer } from './transports/kafka/kafka-package';
export type {
  ServerTransport,
  ClientTransport,
  MessageDispatcher,
  ReplyFn,
  ReplyHandler,
  DispatchResult,
  SettleFn,
  OutgoingRequest,
  OutgoingEvent,
  SendInfo,
} from './interfaces/transport.interface';
export { MqttContext } from './context/mqtt.context';
export { MqttRecord, MqttRecordBuilder } from './transports/mqtt/mqtt-record';
export { MqttServerTransport } from './transports/mqtt/mqtt-server';
export { MqttClientTransport } from './transports/mqtt/mqtt-client';
export type { MqttClient, MqttPacket } from './transports/mqtt/mqtt-package';
export type {
  MqttTransportOptions,
  MqttClientKind,
  MqttSubscribeOptions,
  MqttPublishOptions,
  MqttPublishProperties,
  MqttQoS,
} from './interfaces/mqtt-options.interface';
export type { MqttMicroserviceOptions } from './interfaces/microservice-options.interface';
export type { MqttClientOptions } from './interfaces/client-options.interface';
export { GrpcContext } from './context/grpc.context';
export type { GrpcServerCall, GrpcCallback } from './context/grpc.context';
export {
  GrpcMethod,
  GrpcStreamMethod,
  GrpcStreamCall,
  GrpcMethodStreamingType,
} from './decorators/grpc.decorators';
export type { GrpcPattern } from './decorators/grpc.decorators';
export { GrpcServerTransport } from './transports/grpc/grpc-server';
export { ClientGrpc, GrpcClientTransport } from './transports/grpc/grpc-client';
export type { GrpcServiceMethods } from './transports/grpc/grpc-client';
export type { GrpcCallOptions } from './transports/grpc/grpc-client-methods';
export type { GrpcMetadata } from './transports/grpc/grpc-package';
export type {
  GrpcTransportOptions,
  GrpcKeepaliveOptions,
} from './interfaces/grpc-options.interface';
export type { GrpcMicroserviceOptions } from './interfaces/microservice-options.interface';
export type { GrpcClientOptions } from './interfaces/client-options.interface';
