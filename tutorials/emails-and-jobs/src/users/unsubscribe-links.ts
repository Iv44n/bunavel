import { Injectable, inject } from 'bunavel';
import { safeEqual } from 'bunavel/auth';
import { APP_URL, UNSUBSCRIBE_SECRET } from '../app.constants';

/**
 * Unsubscribe links carry `<userId>.<signature>`: an HMAC of the user id, so nothing is stored and
 * no one can unsubscribe another user without the secret. They don't expire, since they sit in
 * old emails, and using one twice does nothing more.
 */
@Injectable()
export class UnsubscribeLinks {
  private readonly secret = inject(UNSUBSCRIBE_SECRET);
  private readonly appUrl = inject(APP_URL);

  url(userId: number): string {
    const url = new URL('/unsubscribe', this.appUrl);

    url.searchParams.set('token', `${userId}.${this.sign(userId)}`);

    return url.href;
  }

  /** The user id a token was signed for, or null. Compared in constant time. */
  verify(token: string): number | null {
    const [id, signature = ''] = token.split('.');
    const userId = Number(id);

    if (!Number.isSafeInteger(userId) || userId < 1) return null;

    return safeEqual(signature, this.sign(userId)) ? userId : null;
  }

  private sign(userId: number): string {
    return new Bun.CryptoHasher('sha256', this.secret)
      .update(`unsubscribe:${userId}`)
      .digest('base64url');
  }
}
