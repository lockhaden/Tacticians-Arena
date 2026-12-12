import { NextResponse, type NextRequest } from 'next/server';

/** Riot's static CDN: profile icon images and the versions list. */
const DDRAGON = 'https://ddragon.leagueoflegends.com';

/**
 * Content-Security-Policy with a fresh nonce per request. Next.js reads the
 * nonce from the request header and puts it on its own scripts, so only
 * scripts we serve run, even if some text ever slips into the page as HTML.
 * Styles allow 'unsafe-inline' because React style={{...}} attributes can't
 * carry a nonce; injected CSS can't run code.
 */
export function contentSecurityPolicy(nonce: string, dev: boolean): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${DDRAGON}`,
    "font-src 'self'",
    `connect-src 'self' ${DDRAGON}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const csp = contentSecurityPolicy(nonce, process.env.NODE_ENV === 'development');

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', csp);
  return response;
}

export const config = {
  matcher: [
    {
      // Pages only: not the API rewrite, static files or the icon.
      source: '/((?!api|_next/static|_next/image|favicon.ico|icon.svg).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
