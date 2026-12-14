# 18 · Microservices over MQTT

A cats microservice that takes its messages from an MQTT broker, and an HTTP shelter API that calls it
through a `ClientProxy`. Each pattern is a topic: `send()` publishes a request and gets the reply on a
topic of the client's own, `emit()` publishes an event, here with QoS 1 so it resolves once the broker
acknowledged it. The transport runs on bunavel's own MQTT client (3.1.1 and 5, on `Bun.connect`), so
there is nothing to install. Apart from `src/config/cats-transport.ts`, the pattern names and the QoS
record in `shelter.service.ts`, the code is the same as the TCP sample.

## Run it

Start an MQTT broker (Mosquitto, EMQX...) on `localhost:1883`, or set `MQTT_URL`, then:

```sh
bun src/service.ts     # the cats service, subscribed with QoS 1
bun src/main.ts        # the HTTP API on PORT (default 3000)
TEST_MQTT_URL=mqtt://localhost:1883 bun test   # the e2e tests skip without TEST_MQTT_URL
```

The transport is registered by `import 'bunavel/microservices/mqtt'`, in
`src/config/cats-transport.ts`, which both apps load. The topics carry a `sample-18/` prefix, since
every app on one broker shares its topics.

## Try it

```sh
$ curl -X POST localhost:3000/cats -H 'content-type: application/json' -d '{"name":"Tom","age":3}'
{"id":1,"name":"Tom","age":3,"adoptedBy":null}

$ curl localhost:3000/cats
[{"id":1,"name":"Tom","age":3,"adoptedBy":null}]

$ curl localhost:3000/cats/7
{"statusCode":404,"message":"Cat 7 not found"}

$ curl -X POST localhost:3000/cats/1/adoptions -H 'content-type: application/json' -d '{"adopter":"Ada"}'
{"accepted":true}

$ curl localhost:3000/cats/1
{"id":1,"name":"Tom","age":3,"adoptedBy":"Ada"}
```

Nobody answers a topic no service subscribes to, so with the service stopped a request fails at the
client's timeout (5 s here) and the API answers 504.

## Where to look

- `src/config/cats-transport.ts`: `Transport.MQTT` options, with `subscribeOptions: { qos: 1 }`.
- `src/shelter/shelter.service.ts`: `send()`, and `emit()` with an `MqttRecordBuilder` record.
- `src/cats/cats.controller.ts`: the handlers, the same on every transport.

Docs: [MQTT transport](/docs/microservices/mqtt), [Microservices overview](/docs/microservices/overview).
