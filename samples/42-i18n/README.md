# 42-i18n

A cats shelter API that answers in English or French. `I18nModule` loads the catalogs in `locales/`
(JSON for root keys, YAML per namespace) with `FileLoader`, picks each request's language from
`?lang=` and then `Accept-Language`, and translates validation errors too. The messages use ICU
plurals and currency formatting, and the catalog keys are typed from the generated
`src/i18n.generated.d.ts`, so a misspelled key is a compile error.

Docs: [Internationalization](/docs/application/internationalization)
(`docs/content/docs/application/internationalization.mdx`) and
[Validation](/docs/overview/validation).

## Run

```sh
bun src/main.ts
```

`PORT` defaults to 3000. The cats are kept in memory. Booting outside production rewrites
`src/i18n.generated.d.ts` when the catalog keys change.

## Try it

```sh
curl 'localhost:3000/greeting?name=Ada'
# {"lang":"en","message":"Hello, Ada!"}

curl 'localhost:3000/greeting?name=Ada' -H 'accept-language: fr-CH, fr;q=0.9'
# {"lang":"fr","message":"Bonjour, Ada !"}

curl -X POST localhost:3000/cats -H 'content-type: application/json' -d '{"name":"Tom","age":3}'
# {"cat":{"id":1,"name":"Tom","age":3},"message":"Tom joined the shelter"}

curl -X POST 'localhost:3000/cats?lang=fr' -H 'content-type: application/json' -d '{"name":"Félix","age":0}'
# {"cat":{"id":2,"name":"Félix","age":0},"message":"Félix est arrivé au refuge"}

curl localhost:3000/cats
# {"summary":"2 cats in the shelter","cats":[{"id":1,"name":"Tom","age":3},{"id":2,"name":"Félix","age":0}]}

curl localhost:3000/cats/2/fee -H 'accept-language: fr'
# {"amount":120,"message":"Frais d'adoption pour Félix : 120,00 €"}

curl localhost:3000/cats/2/fee -H 'accept-language: en-GB'
# {"amount":120,"message":"Adoption fee for Félix: €120.00"}
```

Invalid bodies are answered in the request's language. `name` uses a catalog key as its zod
message (`errors.name_short`); `age` has none, so its issue code finds `validation.too_small_number`
or `validation.invalid_type`:

```sh
curl -X POST localhost:3000/cats -H 'content-type: application/json' -H 'accept-language: fr' \
  -d '{"name":"Al","age":-1}'
# {"statusCode":400,"message":"Validation failed","issues":[
#   {"in":"body","path":"name","message":"name : au moins 3 caractères"},
#   {"in":"body","path":"age","message":"age doit être au moins 0"}]}

curl -X POST localhost:3000/cats -H 'content-type: application/json' -d '{"name":"Al"}'
# {"statusCode":400,"message":"Validation failed","issues":[
#   {"in":"body","path":"name","message":"name needs at least 3 characters"},
#   {"in":"body","path":"age","message":"age is missing or has the wrong type"}]}
```

## Test

```sh
bun test
```

The e2e test covers language resolution, plurals, number formatting and translated validation and
exception messages. The unit test translates outside a request, with `runInLanguage()` and
`i18n.translator()`, against in-memory catalogs. No service is needed.
