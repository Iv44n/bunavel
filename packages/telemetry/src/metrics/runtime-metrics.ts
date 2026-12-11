import { LoopLag } from './loop-lag';
import type { Metrics } from './metrics';

/**
 * Process and runtime gauges, read at collection: event loop delay (see LoopLag), memory,
 * CPU time and uptime. Returns the stop function.
 */
export function registerRuntimeMetrics(metrics: Metrics): () => void {
  const loop = new LoopLag().start();
  const seconds = (ns: number) => (Number.isFinite(ns) ? ns / 1e9 : 0);
  const delay = (name: string, read: () => number, description: string) =>
    metrics.observableGauge(name, () => seconds(read()), { unit: 's', description });

  delay(
    'nodejs.eventloop.delay.p50',
    () => loop.percentile(50),
    'Event loop delay, 50th percentile.',
  );
  delay(
    'nodejs.eventloop.delay.p90',
    () => loop.percentile(90),
    'Event loop delay, 90th percentile.',
  );
  delay(
    'nodejs.eventloop.delay.p99',
    () => loop.percentile(99),
    'Event loop delay, 99th percentile.',
  );
  delay('nodejs.eventloop.delay.max', () => loop.max, 'Event loop delay, maximum.');
  delay('nodejs.eventloop.delay.mean', () => loop.mean, 'Event loop delay, mean.');
  metrics.observableGauge('process.memory.usage', () => process.memoryUsage.rss(), {
    unit: 'By',
    description: 'Resident set size of the process.',
  });
  metrics.observableGauge(
    'bunavel.runtime.heap',
    () => {
      const m = process.memoryUsage();

      return [
        { value: m.heapUsed, attributes: { 'heap.state': 'used' } },
        { value: m.heapTotal, attributes: { 'heap.state': 'total' } },
      ];
    },
    { unit: 'By', description: 'JavaScript heap of the process.' },
  );
  metrics.observableGauge(
    'process.cpu.time',
    () => {
      const cpu = process.cpuUsage();

      return [
        { value: cpu.user / 1e6, attributes: { 'cpu.mode': 'user' } },
        { value: cpu.system / 1e6, attributes: { 'cpu.mode': 'system' } },
      ];
    },
    { unit: 's', description: 'CPU time used by the process.' },
  );
  metrics.observableGauge('process.uptime', () => process.uptime(), {
    unit: 's',
    description: 'Time since the process started.',
  });

  return () => loop.stop();
}
