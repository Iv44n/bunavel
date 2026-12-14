import Link from 'next/link';

export default function HomePage() {
  return (
    <div className="flex flex-col justify-center items-center text-center flex-1 gap-6 px-4">
      <h1 className="text-4xl font-bold">bunavel</h1>
      <p className="max-w-xl text-fd-muted-foreground">
        A decorator, module and dependency-injection framework built directly on Bun primitives.
      </p>
      <div className="flex gap-3">
        <Link
          href="/docs"
          className="rounded-md bg-fd-primary px-4 py-2 text-sm font-medium text-fd-primary-foreground"
        >
          Read the docs
        </Link>
        <Link
          href="/docs/overview/first-steps"
          className="rounded-md border px-4 py-2 text-sm font-medium"
        >
          Quick start
        </Link>
      </div>
    </div>
  );
}
