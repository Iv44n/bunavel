import { ConflictException, Injectable, NotFoundException, inject } from 'bunavel';
import type { CreateProduct, UpdateProduct } from './dto/product.dto';
import type { Product } from './interfaces/product.interface';
import { ProductsRepository } from './products.repository';

@Injectable()
export class ProductsService {
  private readonly products = inject(ProductsRepository);

  /** Customers see active products only; staff see the whole catalog. */
  findAll(isStaff: boolean): Promise<Product[]> {
    return this.products.findAll(isStaff);
  }

  async findOne(id: number, isStaff: boolean): Promise<Product> {
    const product = await this.products.findOne(id);

    if (!product || (!product.active && !isStaff)) {
      throw new NotFoundException(`Product ${id} not found`);
    }

    return product;
  }

  async create(input: CreateProduct): Promise<Product> {
    const product = await this.products.create(input);

    if (!product) throw new ConflictException(`SKU ${input.sku} is already in the catalog`);

    return product;
  }

  async update(id: number, input: UpdateProduct): Promise<Product> {
    const product = await this.products.update(id, input);

    if (!product) throw new NotFoundException(`Product ${id} not found`);

    return product;
  }

  async adjustStock(id: number, delta: number): Promise<Product> {
    const product = await this.products.adjustStock(id, delta);

    if (product) return product;

    if (!(await this.products.findOne(id))) throw new NotFoundException(`Product ${id} not found`);

    throw new ConflictException('Stock cannot go below zero');
  }
}
