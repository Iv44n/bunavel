import { Injectable, NotFoundException, type OnModuleInit } from 'bunavel';
import { InjectModel } from 'bunavel/mongoose';
import type { Model } from 'mongoose';
import type { ListProductsQuery } from './dto/list-products.dto';
import type { CreateProductDto, UpdateProductDto } from './dto/product.dto';
import { productFilter, productSort } from './product-filter';
import { Product, type ProductDocument } from './schemas/product.schema';

export interface ProductsPage {
  items: ProductDocument[];
  total: number;
  page: number;
  limit: number;
  pages: number;
}

@Injectable()
export class ProductsService implements OnModuleInit {
  @InjectModel(Product.name) private readonly products!: Model<Product>;

  /** Waits for the indexes (the unique SKU among them) before the app takes requests. */
  async onModuleInit() {
    await this.products.init();
  }

  create(dto: CreateProductDto): Promise<ProductDocument> {
    return this.products.create(dto);
  }

  async list(query: ListProductsQuery): Promise<ProductsPage> {
    const filter = productFilter(query);
    const { page, limit } = query;
    // Queries are thenables, not promises: exec() makes them real promises.
    const [items, total] = await Promise.all([
      this.products
        .find(filter)
        .sort(productSort(query.sort))
        .skip((page - 1) * limit)
        .limit(limit)
        .exec(),
      this.products.countDocuments(filter).exec(),
    ]);

    return { items, total, page, limit, pages: Math.ceil(total / limit) };
  }

  async findOne(id: string): Promise<ProductDocument> {
    const product = await this.products.findById(id).exec();

    if (!product) throw new NotFoundException('Product not found');

    return product;
  }

  async update(id: string, dto: UpdateProductDto): Promise<ProductDocument> {
    const product = await this.products
      .findByIdAndUpdate(id, dto, { returnDocument: 'after', runValidators: true })
      .exec();

    if (!product) throw new NotFoundException('Product not found');

    return product;
  }

  async remove(id: string): Promise<void> {
    const { deletedCount } = await this.products.deleteOne({ _id: id }).exec();

    if (deletedCount === 0) throw new NotFoundException('Product not found');
  }
}
