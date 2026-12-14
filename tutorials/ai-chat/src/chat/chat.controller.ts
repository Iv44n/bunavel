import {
  Controller,
  Get,
  NotFoundException,
  Post,
  UseGuards,
  inject,
  sse,
  type Ctx,
} from 'bunavel';
import { AuthGuard } from 'bunavel/auth';
import { Throttle, ThrottlerGuard } from 'bunavel/throttler';
import { REPLY_TIMEOUT_MS } from './chat.constants';
import { ChatService } from './chat.service';
import { ConversationsStore } from './conversations.store';
import { ChatRequestDto, ConversationParams } from './dto/chat.dto';

// AuthGuard first: the throttler counts per signed-in user.
@Controller('/chat')
@UseGuards(AuthGuard, ThrottlerGuard)
export class ChatController {
  private readonly chat = inject(ChatService);
  private readonly conversations = inject(ConversationsStore);

  /**
   * Streams the reply as Server-Sent Events. The body is validated, the conversation looked up
   * and the turn checked before the stream starts, so those failures are ordinary JSON errors.
   */
  @Post('/', { body: ChatRequestDto })
  @Throttle({ default: { limit: 20 } }) // model calls cost money: 20 replies a minute
  send(ctx: Ctx<'/', { body: typeof ChatRequestDto }>) {
    const userId = ctx.user!.id;
    const { message, conversationId } = ctx.body;
    const conversation = conversationId
      ? this.conversations.find(userId, conversationId)
      : this.conversations.start(userId);

    if (!conversation) throw new NotFoundException('Conversation not found');

    // Stops the reply when the client leaves, or when it runs past REPLY_TIMEOUT_MS.
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(REPLY_TIMEOUT_MS)]);

    return sse(ctx, this.chat.reply(userId, conversation, message, signal));
  }

  @Get('/conversations')
  list(ctx: Ctx<'/conversations'>) {
    return this.conversations.list(ctx.user!.id).map(({ id, createdAt, messages }) => ({
      id,
      createdAt,
      messages: messages.length,
    }));
  }

  @Get('/conversations/:id', { params: ConversationParams })
  findOne(ctx: Ctx<'/conversations/:id', { params: typeof ConversationParams }>) {
    const conversation = this.conversations.find(ctx.user!.id, ctx.params.id);

    if (!conversation) throw new NotFoundException('Conversation not found');

    return conversation;
  }
}
