import { Module } from 'bunavel';
import { PostsModule } from '../posts/posts.module';
import { UsersModule } from '../users/users.module';
import { CommentsRepository } from './comments.repository';
import { CommentsResolver } from './comments.resolver';
import { CommentsService } from './comments.service';
import { PostCommentsResolver } from './post-comments.resolver';

@Module({
  imports: [UsersModule, PostsModule],
  providers: [CommentsRepository, CommentsService, CommentsResolver, PostCommentsResolver],
})
export class CommentsModule {}
