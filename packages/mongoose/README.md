# @bunavel/mongoose

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

`MongooseModule` for bunavel: `forRoot`, `forRootAsync` and `forFeature`, named connections, `@InjectModel` and `@InjectConnection`, `@Schema`, `@Prop` and `SchemaFactory` on standard decorators, and `@Transactional()` over sessions with AsyncLocalStorage.

## Install

```sh
bun add bunavel mongoose
```

`bunavel` re-exports it as `bunavel/mongoose`.

## Example

```ts
import { Module } from 'bunavel';
import { MongooseModule, Prop, Schema, SchemaFactory } from 'bunavel/mongoose';

@Schema({ timestamps: true })
export class Cat {
  @Prop({ type: String, required: true }) name!: string;
  @Prop({ type: Number, min: 0 }) age!: number;
  @Prop([String]) tags!: string[];
}

export const CatSchema = SchemaFactory.createForClass(Cat);

@Module({
  imports: [
    MongooseModule.forRoot(process.env.MONGO_URL!),
    MongooseModule.forFeature([{ name: Cat.name, schema: CatSchema }]),
  ],
})
export class AppModule {}
```

## Documentation

- [/docs/data/mongodb](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/data/mongodb.mdx)

## License

MIT
