/** Called on request-scoped (and request-created transient) instances when their request ends. */
export interface OnRequestDestroy {
  onRequestDestroy(): unknown;
}
