import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared';
import { Wordmark } from '@/components/logo';
import { HeaderActions } from '@/components/header-actions';
import { XIcon } from '@/components/x-icon';
import { appName, repoUrl, xUrl } from './shared';

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      // JSX supported
      title: <Wordmark aria-label={appName} className="h-[21px] w-auto" />,
    },
    links: [
      { text: 'Blog', url: '/blog', active: 'nested-url' },
      { type: 'icon', label: 'X (Twitter)', text: 'X', icon: <XIcon />, url: xUrl, external: true },
    ],
    githubUrl: repoUrl,
    // The small-screen header's search button, with the GitHub and X links beside it. `components` is
    // deprecated in favour of `slots.searchTrigger`, which needs client components; move when it goes.
    searchToggle: { components: { sm: <HeaderActions repoUrl={repoUrl} xUrl={xUrl} /> } },
  };
}
