import type { NextRequest } from 'next/server';
import { authorizeRequest } from './lib/auth/access';

/**
 * Whole-app PaperTrail token authentication. Optional in `next dev`, fail-closed in production and
 * on Cloudflare unless PAPERTRAIL_ALLOW_UNAUTHENTICATED=true (see lib/auth/access.ts).
 */
export function middleware(request: NextRequest) {
  return authorizeRequest(request);
}

// Keep framework chunks out of the middleware invocation path. Other public assets are checked in
// `isPublicPath`, alongside the code that tests authorization behavior.
export const config = {
  matcher: ['/((?!_next/).*)'],
};
