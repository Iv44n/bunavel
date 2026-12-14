import { Module } from 'bunavel';
import { UsersModule } from '../users/users.module';
import { PostsRepository } from './posts.repository';
import { PostsResolver } from './posts.resolver';
import { PostsService } from './posts.service';

@Module({
  imports: [UsersModule],
  providers: [PostsRepository, PostsService, PostsResolver],
  exports: [PostsService],
})
export class PostsModule {}
