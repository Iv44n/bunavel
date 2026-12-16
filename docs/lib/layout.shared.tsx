import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared';
import { Wordmark } from '@/components/logo';
import { appName, repoUrl } from './shared';

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      // JSX supported
      title: <Wordmark aria-label={appName} className="h-[21px] w-auto" />,
    },
    links: [{ text: 'Blog', url: '/blog', active: 'nested-url' }],
    githubUrl: repoUrl,
  };
}
