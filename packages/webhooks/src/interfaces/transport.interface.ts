/** One signed request, as the worker hands it to the transport. */
export interface WebhookRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  /** For logs and fakes. */
  readonly deliveryId: string;
  readonly messageId: string;
  readonly endpointId: string;
  readonly tenant: string;
  readonly type: string;
  readonly attempt: number;
}

export interface WebhookSendOptions {
  /** Aborts at `delivery.timeout`, or when shutdown gives up waiting. */
  readonly signal: AbortSignal;
  /** Read at most this many bytes of the response body. */
  readonly maxResponseSize: number;
}

/** What came back. Any status is a response; only 2xx is success. */
export interface WebhookResponse {
  readonly status: number;
  readonly headers: Headers;
  /** The first `maxResponseSize` bytes of the body, decoded as UTF-8. */
  readonly body: string;
}

/**
 * Sends a signed request. The default is `HttpWebhookTransport` (fetch with SSRF checks, a
 * pinned IP, no redirects, bounded reads). Throw `WebhookDestinationBlockedError` or
 * `NonRetryableWebhookError` to fail the delivery at once; any other error is retried.
 */
export interface WebhookTransport {
  send(request: WebhookRequest, options: WebhookSendOptions): Promise<WebhookResponse>;
}
