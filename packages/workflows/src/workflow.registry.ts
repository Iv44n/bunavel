import { inject, ModuleRef, type Class } from '@bunavel/core';
import { getWorkflowMeta } from './decorators/workflow.decorator';
import { UnknownWorkflowError } from './errors';
import type { ResolvedRetry } from './interfaces/resolved-options.interface';
import type { WorkflowRef, WorkflowRunner } from './interfaces/workflow-context.interface';
import {
  checkPriority,
  normalizeSchedule,
  type NormalizedSchedule,
} from './schedule/schedule-spec';
import type { ClaimDefinition } from './store/claims';
import { checkId } from './utils/identifiers';
import { resolveRetry } from './utils/retry';
import { toCount, toMs } from './utils/to-ms';
import { MAX_SCHEDULE_ID_LENGTH, WORKFLOWS_OPTIONS } from './workflows.constants';

/** @internal A `@Workflow` class found on a provider, its options resolved. */
export interface RegisteredWorkflow {
  readonly name: string;
  readonly version: number;
  readonly cls: Class;
  readonly instance: WorkflowRunner;
  readonly timeoutMs: number | undefined;
  readonly retry: ResolvedRetry;
  readonly priority: number | undefined;
  readonly concurrency: { limit: number; key?: (input: any) => string } | undefined;
  readonly rateLimit: { max: number; durationMs: number; key?: (input: any) => string } | undefined;
  readonly schedules: ReadonlyArray<NormalizedSchedule & { id: string }>;
}

/**
 * Finds `@Workflow` classes among the app's singleton providers (at onModuleInit, and again at
 * bootstrap for classes built by app.init()) and resolves their options, so a bad option fails
 * boot. Several versions of one name may be registered side by side.
 */
export class WorkflowRegistry {
  private readonly options = inject(WORKFLOWS_OPTIONS);
  private readonly moduleRef = inject(ModuleRef);
  private readonly seen = new WeakSet<object>();
  private readonly byName = new Map<string, Map<number, RegisteredWorkflow>>();
  private readonly byClass = new Map<Function, RegisteredWorkflow>();

  onModuleInit(): void {
    this.explore();
  }

  onApplicationBootstrap(): void {
    this.explore();
  }

  /** Every registered workflow, each version. */
  all(): RegisteredWorkflow[] {
    return [...this.byName.values()].flatMap((m) => [...m.values()]);
  }

  /** The highest registered version of each name. */
  latest(): RegisteredWorkflow[] {
    return [...this.byName.values()].map(
      (m) => [...m.values()].sort((a, b) => b.version - a.version)[0]!,
    );
  }

  names(): string[] {
    return [...this.byName.keys()];
  }

  /** A registered version (the highest when `version` is unset), or undefined. */
  find(name: string, version?: number): RegisteredWorkflow | undefined {
    const versions = this.byName.get(name);

    if (!versions) return undefined;

    if (version !== undefined) return versions.get(version);

    return [...versions.values()].sort((a, b) => b.version - a.version)[0];
  }

  /** A workflow by class or name; a class must be registered. */
  resolve(
    ref: WorkflowRef,
    version?: number,
  ): { name: string; def: RegisteredWorkflow | undefined } {
    if (typeof ref === 'string')
      return { name: checkId(ref, 'workflow name'), def: this.find(ref, version) };

    const def = this.byClass.get(ref);

    if (!def) {
      const meta = getWorkflowMeta(ref);

      if (!meta) throw new UnknownWorkflowError(`${ref.name} has no @Workflow decorator`);

      throw new UnknownWorkflowError(
        `${ref.name} (@Workflow("${meta.name}")) is not registered: add it to a module's providers`,
      );
    }

    if (version !== undefined && version !== def.version) {
      const other = this.find(def.name, version);

      if (!other)
        throw new UnknownWorkflowError(
          `workflow "${def.name}" has no registered version ${version}`,
        );

      return { name: def.name, def: other };
    }

    return { name: def.name, def };
  }

  /** What claims need: each name with its versions, and the highest version's limits. */
  claimDefinitions(): ClaimDefinition[] {
    return [...this.byName.entries()].map(([name, versions]) => {
      const top = [...versions.values()].sort((a, b) => b.version - a.version)[0]!;

      return {
        name,
        versions: [...versions.keys()],
        concurrency: top.concurrency ? { limit: top.concurrency.limit } : undefined,
        rateLimit: top.rateLimit
          ? { max: top.rateLimit.max, durationMs: top.rateLimit.durationMs }
          : undefined,
      };
    });
  }

  /** Bind workflows of instances not seen yet. Safe to call more than once. */
  explore(): void {
    const modules = this.moduleRef.container.modules;

    for (const mod of modules)
      for (const { cls, reason } of mod.nonSingletons())
        if (getWorkflowMeta(cls))
          throw new Error(
            `@Workflow on ${cls.name}, but ${cls.name} is ${reason}. Workflows need a singleton provider`,
          );

    for (const mod of modules) {
      for (const instance of mod.instances()) {
        if (typeof instance !== 'object' || instance === null || this.seen.has(instance)) continue;

        this.seen.add(instance);
        const ctor: unknown = instance.constructor;

        if (typeof ctor !== 'function') continue;

        const meta = getWorkflowMeta(ctor);

        if (!meta || this.byClass.has(ctor)) continue;

        const def = this.build(meta.name, meta.options, ctor as Class, instance as WorkflowRunner);
        const versions = this.byName.get(def.name) ?? new Map<number, RegisteredWorkflow>();
        const clash = versions.get(def.version);

        if (clash)
          throw new Error(
            `@Workflow("${def.name}") version ${def.version} is registered twice (${clash.cls.name} and ${ctor.name}); give one a new version`,
          );

        versions.set(def.version, def);
        this.byName.set(def.name, versions);
        this.byClass.set(ctor, def);
      }
    }
  }

  private build(
    name: string,
    o: import('./interfaces/workflow-options.interface').WorkflowOptions<any>,
    cls: Class,
    instance: WorkflowRunner,
  ): RegisteredWorkflow {
    const what = `@Workflow("${name}")`;
    const version = toCount(o.version, `${what} version`, 1);
    let concurrency: RegisteredWorkflow['concurrency'];

    if (o.concurrency !== undefined) {
      if (o.concurrency.key !== undefined && typeof o.concurrency.key !== 'function')
        throw new TypeError(`${what} concurrency.key must be a function of the input`);

      concurrency = {
        limit: toCount(o.concurrency.limit, `${what} concurrency.limit`, 1),
        key: o.concurrency.key,
      };
    }

    let rateLimit: RegisteredWorkflow['rateLimit'];

    if (o.rateLimit !== undefined) {
      if (o.rateLimit.key !== undefined && typeof o.rateLimit.key !== 'function')
        throw new TypeError(`${what} rateLimit.key must be a function of the input`);

      rateLimit = {
        max: toCount(o.rateLimit.max, `${what} rateLimit.max`, 1),
        durationMs: toMs(o.rateLimit.duration, `${what} rateLimit.duration`),
        key: o.rateLimit.key,
      };
    }

    const schedules = (o.schedules ?? []).map((s, i) => {
      const id = checkId(s?.id, `${what} schedules[${i}].id`, MAX_SCHEDULE_ID_LENGTH);

      return { id, ...normalizeSchedule(s, `${what} schedule "${id}"`, true) };
    });

    return {
      name,
      version,
      cls,
      instance,
      timeoutMs: o.timeout === undefined ? undefined : toMs(o.timeout, `${what} timeout`),
      retry: resolveRetry(o.retry, this.options.retry, `${what} retry`),
      priority: checkPriority(o.priority, `${what} priority`),
      concurrency,
      rateLimit,
      schedules,
    };
  }
}
