# 35 · Encryption and hashing

A users API that stores nothing readable. Passwords are hashed with `Passwords` (`Bun.password`,
argon2id), and a legacy bcrypt hash is upgraded on the next login with `verifyAndRehash()`. The email
and tax id are encrypted with `Encryption` (AES-256-GCM), bound to their column and row as additional
data (`users.email:<id>`), so a token moved to another row or column won't decrypt, and a blind
index (`encryption.hash()`) finds a user by email without decrypting anything. The
tests also rotate the encryption keys, re-encrypt the rows and read them with only the new key. Login
verifies against a dummy hash when the email is unknown, so timing doesn't reveal which emails exist.
The lookup routes return personal data; a real app would put them behind authentication.

## Run it

```sh
bun src/main.ts    # http://localhost:3000
bun test
```

The keys come from the environment. Outside production, development values are used when they are
unset; in production the app refuses to boot without them:

```sh
bun -e "console.log(require('bunavel/auth').generateKey())"   # make a key
APP_KEYS=2027:<new key>,2026:<old key> INDEX_SECRET=<long random secret> bun src/main.ts
```

`APP_KEYS` lists every key that may decrypt, current first. `INDEX_SECRET` derives the blind-index key,
which is separate so rotating `APP_KEYS` leaves every index valid.

## Try it

```sh
curl -X POST http://localhost:3000/users -H 'content-type: application/json' \
  -d '{"email":"Ada@Example.com","password":"correct horse battery","taxId":"123-45-6789"}'
curl -X POST http://localhost:3000/users/login -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","password":"correct horse battery"}'
curl -X POST http://localhost:3000/users/login -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","password":"wrong password"}'
curl 'http://localhost:3000/users/by-email?email=ADA@example.com'
curl -X POST http://localhost:3000/users -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","password":"correct horse battery","taxId":"123-45-6789"}'
```

```json
{"id":"3f31df01-a471-434f-80ff-ddc28eff4efd","email":"ada@example.com","taxId":"***-**-6789"}
{"id":"3f31df01-a471-434f-80ff-ddc28eff4efd","email":"ada@example.com","taxId":"***-**-6789"}
{"statusCode":401,"message":"Wrong email or password"}
{"id":"3f31df01-a471-434f-80ff-ddc28eff4efd","email":"ada@example.com","taxId":"***-**-6789"}
{"statusCode":409,"message":"Email already registered"}
```

What the row holds instead: a `$argon2id$...` hash, `v1.2026.<base64url>` tokens for the email and tax
id, and a 43-character blind index.

## Docs

- [Encryption and hashing](/docs/security/encryption-and-hashing)
