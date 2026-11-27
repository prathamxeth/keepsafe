import type { NextRequest } from 'next/server';
import { authorizeRequest } from './lib/auth/access';

/** Optional whole-app PaperTrail token authentication. */
export function middleware(request: NextRequest) {
  return authorizeRequest(request);
}

// Keep framework chunks out of the middleware invocation path. Other public assets are checked in
// `isPublicPath`, alongside the code that tests authorization behavior.
export const config = {
  matcher: ['/((?!_next/).*)'],
};
