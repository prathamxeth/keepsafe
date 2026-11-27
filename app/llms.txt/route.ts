import { handleLlmsTxt } from '@/lib/api/llms';

export const runtime = 'nodejs';

export function GET(): Response {
  return handleLlmsTxt();
}
