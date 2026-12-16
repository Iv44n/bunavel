import { docsLlms } from '@/lib/source';

// written to a file at build time
export const dynamic = 'force-static';
export const revalidate = false;

export async function GET() {
  return (await docsLlms.serve('/llms-full.txt'))!;
}
