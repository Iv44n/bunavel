import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared';
import { Wordmark } from '@/components/logo';
import { HeaderActions } from '@/components/header-actions';
import { appName, repoUrl } from './shared';

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      // JSX supported
      title: <Wordmark aria-label={appName} className="h-[21px] w-auto" />,
    },
    links: [{ text: 'Blog', url: '/blog', active: 'nested-url' }],
    githubUrl: repoUrl,
    // The small-screen header's search button, with the GitHub link beside it. `components` is
    // deprecated in favour of `slots.searchTrigger`, which needs client components; move when it goes.
    searchToggle: { components: { sm: <HeaderActions repoUrl={repoUrl} /> } },
  };
}
