import { InjectionToken } from 'bunavel';

export type ReportOptions = { currency: string };

export const REPORT_OPTIONS = new InjectionToken<ReportOptions>('REPORT_OPTIONS');
