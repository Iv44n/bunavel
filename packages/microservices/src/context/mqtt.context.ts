import type { MqttPacket } from '../transports/mqtt/mqtt-package';

/**
 * The MQTT transport's context: the topic a message arrived on and its PUBLISH packet (QoS,
 * retain flag, MQTT 5 properties).
 *
 *   @EventPattern('sensors/+/temperature')
 *   reading(value: number, ctx: MqttContext) {
 *     const sensor = ctx.getTopic().split('/')[1];
 *     ...
 *   }
 */
export class MqttContext {
  constructor(private readonly args: [topic: string, packet: MqttPacket]) {}

  /** The topic the message was published on (`sensors/7/temperature` for `sensors/+/temperature`). */
  getTopic(): string {
    return this.args[0];
  }

  /** The PUBLISH packet as `mqtt` received it: `qos`, `retain`, `properties`... */
  getPacket(): MqttPacket {
    return this.args[1];
  }

  /**
   * The MQTT 5 user properties with a single value each (one with several values is only
   * in `getPacket().properties`). Undefined when there are none (always, over MQTT 3).
   */
  getMetadata(): Record<string, string> | undefined {
    const props = this.args[1].properties?.userProperties;

    if (!props) return undefined;

    let out: Record<string, string> | undefined;

    for (const [key, value] of Object.entries(props))
      if (typeof value === 'string') (out ??= {})[key] = value;

    return out;
  }
}
