import type { MqttClient } from '../mqtt-package';
import { MqttClientBase } from './mqtt-client-base';
import { callSafely } from './mqtt-emitter';
import {
  propertiesError,
  publishOp,
  subscriptions,
  type PublishOptions,
  type SubscribeOptions,
} from './mqtt-ops';
import type { MqttProperties } from './mqtt-properties';
import type { Callback, SubscribeCallback } from './mqtt-session';

const noop = () => {};

/**
 * bunavel's MQTT 3.1.1 and 5 client, on Bun.connect: the part of `mqtt`'s MqttClient the
 * transport uses, with the same events and the same reconnect, resubscribe and offline
 * queue behaviour. It connects at once and reconnects after a lost connection, waiting
 * `reconnectPeriod` ms, then twice as long each failed attempt (up to
 * `reconnectMaxPeriod`). What is published or subscribed while disconnected is sent once
 * reconnected, in order, after the subscriptions are made again; QoS 1 and 2 messages that
 * were in flight are sent again first, as the session's retransmission. (mqtt.js sends the
 * offline queue first and resubscribes after; here a request published while disconnected
 * goes out once its reply topic is subscribed again.)
 */
export class BunavelMqttClient extends MqttClientBase implements MqttClient {
  publish(
    topic: string,
    message: string | Uint8Array,
    options: PublishOptions | Callback = {},
    callback: Callback = noop,
  ): this {
    // publish(topic, message, cb) too, as in mqtt.js.
    const [opts, cb] = typeof options === 'function' ? [{}, options] : [options, callback];

    if (this.disconnecting) return (cb(new Error('client disconnecting')), this);

    if (!this.connected && (opts.qos ?? 0) === 0 && !this.options.queueQoSZero)
      return (cb(new Error('No connection to broker')), this);

    const op = publishOp(topic, message, opts, cb, this.v5);

    if (op instanceof Error) return (cb(op), this);

    this.session.submit(op);

    // As mqtt.js calls it once a QoS 1 or 2 message is stored: here, kept in the session.
    if ((opts.qos ?? 0) > 0 && opts.cbStorePut) callSafely(opts.cbStorePut);

    return this;
  }

  subscribe(
    topic: string | string[],
    options: SubscribeOptions | SubscribeCallback = {},
    callback: SubscribeCallback = noop,
  ): this {
    // subscribe(topic, cb) too, as in mqtt.js.
    const [opts, cb] = typeof options === 'function' ? [{}, options] : [options, callback];

    if (this.disconnecting) return (cb(new Error('client disconnecting')), this);

    const subs = subscriptions(Array.isArray(topic) ? topic : [topic], opts);

    if (subs instanceof Error) return (cb(subs), this);

    const properties = this.v5 ? opts.properties : undefined;
    const bad = propertiesError(properties);

    if (bad) return (cb(bad), this);

    // An unsubscribe() before the SUBACK wins: the topic isn't recorded then.
    const since = this.subs.started();

    this.session.submit({
      kind: 'subscribe',
      subs,
      properties,
      cb: (error, granted) => {
        // Made again after a reconnect only once the broker granted it: one that failed
        // (its connection closed first) isn't replayed, as its caller was told it failed.
        // (mqtt.js records it at subscribe() and replays it.)
        if (this.options.resubscribe && granted)
          this.subs.add(
            subs.filter(
              (s, i) => granted[i]!.qos < 0x80 && !this.subs.removedSince(s.topic, since),
            ),
            properties,
          );

        this.subs.settled();
        callSafely(() => cb(error, granted));
      },
    });

    return this;
  }

  unsubscribe(topic: string | string[], opts?: unknown, cb?: Callback): this {
    const done = (typeof opts === 'function' ? opts : cb) as Callback | undefined;
    const topics = Array.isArray(topic) ? topic : [topic];
    const given = typeof opts === 'object' ? (opts as { properties?: MqttProperties }) : undefined;
    const properties = this.v5 ? given?.properties : undefined;
    const bad = propertiesError(properties);

    if (bad) return (done?.(bad), this);

    this.subs.remove(topics);

    if (this.disconnecting) return (done?.(new Error('client disconnecting')), this);

    this.session.submit({ kind: 'unsubscribe', topics, properties, cb: done ?? noop });

    return this;
  }

  /**
   * Ends the client: at once when `force`, else once what is in flight is acknowledged
   * (an `outgoingEmpty` event gives up waiting), then with a DISCONNECT. What waits to be
   * sent, and what is still in flight then, fails.
   */
  end(
    force = false,
    opts?: { reasonCode?: number; properties?: MqttProperties } | (() => void),
    callback?: () => void,
  ): this {
    // end(force, cb) or, as in mqtt.js, end(force, { reasonCode, properties }, cb).
    const cb = (typeof opts === 'function' ? opts : callback) ?? noop;
    const disconnect = typeof opts === 'object' ? opts : {};

    if (this.disconnecting) return (cb(), this);

    // Checked before anything changes: DISCONNECT properties that can't be encoded fail the
    // call (its callback gets the error) and leave the client as it was.
    const bad = this.v5 ? propertiesError(disconnect.properties) : undefined;

    if (bad) return ((cb as (error?: Error) => void)(bad), this);

    this.disconnecting = true;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    let finished = false;

    const finish = () => {
      if (finished) return;

      finished = true;
      this.off('outgoingEmpty', finish);
      const conn = this.conn;

      this.ending = () => {
        this.ending = undefined;
        this.session.failAll(new Error('client disconnecting'));
        this.emitSafely('end');
        callSafely(cb);
      };

      if (!conn) return queueMicrotask(() => this.ending?.());

      if (force || !this.connected) conn.terminate('ended');
      else conn.disconnect(disconnect.reasonCode, this.v5 ? disconnect.properties : undefined);
    };

    if (!force && this.connected && this.session.flights.size > 0)
      this.once('outgoingEmpty', finish);
    else finish();

    // A connection lost meanwhile ends the wait.
    if (!finished) this.ending = finish;

    return this;
  }

  endAsync(force = false): Promise<void> {
    return new Promise((resolve) => this.end(force, resolve));
  }

  /** Starts the first connection (with manualConnect; at once otherwise). */
  connect(): this {
    if (!this.started && !this.disconnecting) {
      this.started = true;
      this.dial();
    }

    return this;
  }
}
