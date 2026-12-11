// Server entry for the `bun build --target=bun` test: run from the output directory, it
// listens on a free port and prints its URL and what app.handle() answers for the page.
import { Bunavel, Controller, Get, Module } from 'bunavel';
import index from './index.html';

@Controller('/api/hello')
class HelloController {
  @Get('/')
  hello() {
    return { hello: 'world' };
  }
}

@Module({ controllers: [HelloController] })
class AppModule {}

const app = await Bunavel.create(AppModule);

app.useHtml('/*', index);
const server = await app.listen({ port: 0 });
const res = await app.handle('/some/client/route');

console.log(
  JSON.stringify({
    url: server.url.href,
    development: server.development,
    handle: { status: res.status, type: res.headers.get('content-type'), body: await res.text() },
  }),
);
