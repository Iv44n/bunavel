import { Catch, type Context, type ExceptionFilter } from 'bunavel';
import { WebhooksError } from 'bunavel/webhooks';

/** Webhook errors carry the HTTP status they mean (400 for a refused URL, 404 for another tenant's id). */
@Catch(WebhooksError)
export class WebhooksErrorFilter implements ExceptionFilter<WebhooksError> {
  catch(error: WebhooksError, ctx: Context) {
    const statusCode = error.status ?? 500;

    ctx.status(statusCode);

    return { statusCode, message: statusCode === 500 ? 'Internal Server Error' : error.message };
  }
}
