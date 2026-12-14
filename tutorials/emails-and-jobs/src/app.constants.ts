import { InjectionToken } from 'bunavel';

/** The public URL of the app, for links in emails. */
export const APP_URL = new InjectionToken<string>('APP_URL');

/** The key that signs unsubscribe links. */
export const UNSUBSCRIBE_SECRET = new InjectionToken<string>('UNSUBSCRIBE_SECRET');
