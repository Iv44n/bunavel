import { Controller, Get, Patch, Post, inject, type Ctx } from 'bunavel';
import { Public, Roles } from 'bunavel/auth';
import {
  AdjustStockDto,
  CreateProductDto,
  ProductIdParams,
  UpdateProductDto,
} from './dto/product.dto';
import { ProductsService } from './products.service';

@Controller('/products')
export class ProductsController {
  private readonly products = inject(ProductsService);

  // Public, but the user is still resolved: staff get inactive products too.
  @Get('/')
  @Public()
  findAll(ctx: Ctx<'/'>) {
    return this.products.findAll(ctx.user?.role === 'staff');
  }

  @Get('/:id', { params: ProductIdParams })
  @Public()
  findOne(ctx: Ctx<'/:id', { params: typeof ProductIdParams }>) {
    return this.products.findOne(ctx.params.id, ctx.user?.role === 'staff');
  }

  @Post('/', { body: CreateProductDto })
  @Roles('staff')
  create(ctx: Ctx<'/', { body: typeof CreateProductDto }>) {
    ctx.status(201);

    return this.products.create(ctx.body);
  }

  @Patch('/:id', { params: ProductIdParams, body: UpdateProductDto })
  @Roles('staff')
  update(ctx: Ctx<'/:id', { params: typeof ProductIdParams; body: typeof UpdateProductDto }>) {
    return this.products.update(ctx.params.id, ctx.body);
  }

  @Post('/:id/stock', { params: ProductIdParams, body: AdjustStockDto })
  @Roles('staff')
  adjustStock(
    ctx: Ctx<'/:id/stock', { params: typeof ProductIdParams; body: typeof AdjustStockDto }>,
  ) {
    return this.products.adjustStock(ctx.params.id, ctx.body.delta);
  }
}
