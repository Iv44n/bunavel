import type { Metadata } from 'next';
import { Benchmarks } from './_components/benchmarks';
import { ComingFromNest } from './_components/coming-from-nest';
import { Footer } from './_components/footer';
import { Hero } from './_components/hero';
import { Laravel } from './_components/laravel';
import { Packages } from './_components/packages';
import { Structure } from './_components/structure';

// Matches the hero and the site-wide Open Graph card (public/og.png).
export const metadata: Metadata = {
  title: { absolute: 'bunavel: structure your Bun app without slowing it down' },
  description:
    'bunavel gives you controllers, modules and dependency injection on Bun. Each route compiles to one function at boot.',
  // the site's address, so copies on other hosts (such as *.pages.dev) don't compete in search
  alternates: { canonical: '/' },
};

export default function HomePage() {
  return (
    <>
      <Hero />
      <Structure />
      <Benchmarks />
      <Laravel />
      <Packages />
      <ComingFromNest />
      <Footer />
    </>
  );
}
