import { RootProvider } from 'fumadocs-ui/provider/next';
import './global.css';
import { Inter } from 'next/font/google';
import type { Metadata } from 'next';
import { appName, siteUrl, xHandle } from '@/lib/shared';

const inter = Inter({
  subsets: ['latin'],
});

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: { template: `%s | ${appName}`, default: appName },
  description:
    'A decorator, module and dependency-injection framework built directly on Bun primitives.',
  // The site-wide card, written by scripts/og-image.tsx. Docs pages replace it with their own.
  openGraph: { siteName: appName, images: [{ url: '/og.png', width: 1200, height: 630 }] },
  twitter: {
    card: 'summary_large_image',
    site: `@${xHandle}`,
    images: ['/og.png'],
  },
};

export default function Layout({ children }: LayoutProps<'/'>) {
  return (
    <html lang="en" className={inter.className} suppressHydrationWarning>
      <body className="flex flex-col min-h-screen">
        {/* the site is static, so search runs in the browser on the index from /api/search */}
        <RootProvider search={{ options: { type: 'static' } }}>{children}</RootProvider>
      </body>
    </html>
  );
}
