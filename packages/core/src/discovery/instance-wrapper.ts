import { Scope } from '../core.constants';
import type { Class, Token } from '../core.types';
import type { ModuleRef, ProviderRecord } from '../di/module-ref';
import type { InstanceWrapper } from '../interfaces/discovery.interface';
import { getInjectableScope } from '../utils/get-injectable-scope';
import { tokenName } from '../utils/token-name';

/** The class of a provider whose class is known before it is built. */
function declaredClass(record: ProviderRecord): Class | undefined {
  const p = record.provider;

  if (typeof p === 'function') return p;

  return 'useClass' in p ? p.useClass : undefined;
}

/** A provider record (or a controller, maybe not built yet) as discovery hands it out. */
export class RecordWrapper implements InstanceWrapper {
  private readonly declared: Class | undefined;

  constructor(
    readonly token: Token,
    readonly host: ModuleRef,
    private readonly record: ProviderRecord | undefined,
    readonly isController: boolean,
  ) {
    this.declared = record ? declaredClass(record) : (token as Class);
  }

  get name(): string {
    return tokenName(this.token);
  }

  get instance(): unknown {
    const r = this.record;

    return r?.state === 'done' ? r.instance : undefined;
  }

  get metatype(): Class | undefined {
    if (this.declared) return this.declared;

    const instance = this.instance;

    // A useValue / useFactory result: its constructor, once there is one (not for
    // Object.create(null) objects).
    if (typeof instance !== 'object' || instance === null) return undefined;

    const ctor: unknown = instance.constructor;

    return typeof ctor === 'function' ? (ctor as Class) : undefined;
  }

  get scope(): Scope {
    const r = this.record;

    if (!r) return getInjectableScope(this.token as Class) ?? Scope.DEFAULT;

    return r.requestBound ? Scope.REQUEST : r.scope;
  }

  get requestChain(): readonly string[] | undefined {
    return this.record?.chain;
  }
}
