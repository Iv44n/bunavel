# @bunavel/auth

Authentication and authorization for bunavel: an `AuthModule` that resolves the user behind each request, `AuthGuard`, `@Public`, `@Roles` and `@Can`, a `Gate` with policies, `Passwords` and `Encryption` services, and a Better Auth integration.

## Install

```sh
bun add bunavel
# only for bunavel/auth/better-auth
bun add better-auth
```

`bunavel` re-exports it as `bunavel/auth` and `bunavel/auth/better-auth`. To install it on its own: `bun add @bunavel/auth @bunavel/core @bunavel/http` (plus `better-auth` for the Better Auth integration).

## Example

```ts
import { Module } from 'bunavel';
import { AuthModule } from 'bunavel/auth';
import { CatsModule } from './cats/cats.module';

const apiKeys = new Map([['k_live_1', { id: 'u1', email: 'ada@example.com', role: 'admin' }]]);

@Module({
  imports: [
    AuthModule.forRoot({
      authenticate: (ctx) => apiKeys.get(ctx.headers.get('x-api-key') ?? '') ?? null,
    }),
    CatsModule,
  ],
})
export class AppModule {}
```

## Documentation

- [/docs/security/authentication](/docs/security/authentication)
- [/docs/security/authorization](/docs/security/authorization)
- [/docs/security/encryption-and-hashing](/docs/security/encryption-and-hashing)

## License

MIT
