import { Controller, Delete, Get, Patch, Post, inject, type Ctx } from 'bunavel';
import {
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
} from 'bunavel/openapi';
import { ListProductsQuery, ProductsPage } from './dto/list-products.dto';
import { CreateProductDto, Product, ProductParams, UpdateProductDto } from './dto/product.dto';
import { ProductsService } from './products.service';

@Controller('/products')
@ApiTags('Products')
export class ProductsController {
  private readonly products = inject(ProductsService);

  @Post('/', { body: CreateProductDto })
  @ApiCreatedResponse({ type: Product })
  @ApiConflictResponse({ description: 'The SKU is taken' })
  async create(ctx: Ctx<'/', { body: typeof CreateProductDto }>) {
    const product = await this.products.create(ctx.body);

    ctx.status(201).header('location', `/products/${product.id}`);

    return product;
  }

  @Get('/', { query: ListProductsQuery })
  @ApiOkResponse({ type: ProductsPage })
  list(ctx: Ctx<'/', { query: typeof ListProductsQuery }>) {
    return this.products.list(ctx.query);
  }

  @Get('/:id', { params: ProductParams })
  @ApiOkResponse({ type: Product })
  @ApiNotFoundResponse()
  findOne(ctx: Ctx<'/:id', { params: typeof ProductParams }>) {
    return this.products.findOne(ctx.params.id);
  }

  @Patch('/:id', { params: ProductParams, body: UpdateProductDto })
  @ApiOkResponse({ type: Product })
  @ApiNotFoundResponse()
  @ApiConflictResponse({ description: 'The SKU is taken' })
  update(ctx: Ctx<'/:id', { params: typeof ProductParams; body: typeof UpdateProductDto }>) {
    return this.products.update(ctx.params.id, ctx.body);
  }

  @Delete('/:id', { params: ProductParams })
  @ApiNoContentResponse()
  @ApiNotFoundResponse()
  remove(ctx: Ctx<'/:id', { params: typeof ProductParams }>) {
    return this.products.remove(ctx.params.id);
  }
}
