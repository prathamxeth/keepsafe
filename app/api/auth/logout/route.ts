import { NextResponse } from 'next/server';
import { clearSessionCookie } from '@/lib/auth/access';
import { rejectCrossOrigin } from '@/lib/api/origin';

export const runtime = 'nodejs';

/**
 * POST /api/auth/logout: expires the papertrail_session cookie (Max-Age=0). It takes no body.
 * Middleware still requires a valid credential, so only a signed-in client can reach it.
 * The browser's Vault Password session lives in page memory and is not touched here.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const cross = rejectCrossOrigin(request);
    if (cross !== null) return cross;
    return clearSessionCookie(NextResponse.json({ status: 'signed_out' }, { headers: { 'Cache-Control': 'no-store' } }), request);
  } catch {
    return Response.json({ error: 'internal_error' }, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
}
