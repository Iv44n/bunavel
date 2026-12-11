// A browser entry: TypeScript that Bun's bundler must strip (the test looks for the marker).
declare const document: { getElementById(id: string): { textContent: string } | null };

interface Greeting {
  marker: string;
  count: number;
}

const greeting: Greeting = { marker: 'fullstack-fixture-entry', count: 41 };
const root = document.getElementById('root');

if (root) root.textContent = `${greeting.marker} ${greeting.count + 1}`;
