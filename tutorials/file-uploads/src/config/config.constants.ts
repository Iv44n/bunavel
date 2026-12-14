import { InjectionToken } from 'bunavel';
import type { AppConfig } from './app-config';

export const APP_CONFIG = new InjectionToken<AppConfig>('AppConfig');
