import { HomeLayout } from 'fumadocs-ui/layouts/home';
import { JetBrains_Mono } from 'next/font/google';
import { baseOptions } from '@/lib/layout.shared';
import './home.css';

const mono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-home-mono',
});

export default function Layout({ children }: LayoutProps<'/'>) {
  const base = baseOptions();

  return (
    <div className={`bv-home ${mono.variable} flex flex-1 flex-col`}>
      <HomeLayout
        {...base}
        links={[
          { text: 'Docs', url: '/docs', active: 'nested-url' },
          { text: 'Tutorials', url: '/docs/tutorials/overview' },
          { text: 'Benchmarks', url: '/#benchmarks', active: 'none' },
          { text: 'Packages', url: '/#packages', active: 'none' },
          // the site-wide text links (Blog) from the shared layout options
          ...(base.links ?? []).filter((link) => link.type !== 'icon'),
          { text: 'NestJS', url: '/#nestjs', active: 'none' },
          { type: 'button', text: 'Get started', url: '/#start', secondary: true, active: 'none' },
          // its icon links (X) after the button, beside the GitHub icon that comes last
          ...(base.links ?? []).filter((link) => link.type === 'icon'),
        ]}
      >
        {children}
      </HomeLayout>
    </div>
  );
}
