// Writes the document to a file for SDK generators and CI: `bun src/generate-openapi.ts [out]`.
import { Bunavel } from 'bunavel';
import { OpenApiModule } from 'bunavel/openapi';
import { AppModule } from './app.module';
import { openApiOptions } from './openapi.config';

const out = Bun.argv[2] ?? 'openapi.json';
const app = await Bunavel.create(AppModule);
const document = OpenApiModule.createDocument(app, openApiOptions);

await Bun.write(out, `${JSON.stringify(document, null, 2)}\n`);
await app.close();
console.log(`wrote ${out}`);
