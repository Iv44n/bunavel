import { Module } from 'bunavel';
import { ProductsModule } from '../products/products.module';
import { CartController } from './cart.controller';
import { CartRepository } from './cart.repository';
import { CartService } from './cart.service';

@Module({
  imports: [ProductsModule],
  controllers: [CartController],
  providers: [CartRepository, CartService],
})
export class CartModule {}
