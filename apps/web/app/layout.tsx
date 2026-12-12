import type { Metadata } from 'next';
import { connection } from 'next/server';
import { Barlow, Chakra_Petch, Geist_Mono } from 'next/font/google';
import type { ReactNode } from 'react';
import { LogoMark } from '@/components/brand';
import { FeedbackLink } from '@/components/feedback-link';
import { SiteHeader } from '@/components/site-header';
import './globals.css';

const LEGAL_SITE = 'https://lockhaden.github.io/tacticians-arena-site';

const barlow = Barlow({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-barlow',
});
const chakra = Chakra_Petch({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  variable: '--font-chakra',
});
const mono = Geist_Mono({ subsets: ['latin'], variable: '--font-geist-mono' });

export const metadata: Metadata = {
  title: 'Tacticians Arena',
  description: 'Compete Beyond Ranked. Tournaments and leagues for League of Legends and TFT.',
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Render every page per request, so each gets its own CSP nonce (see proxy.ts).
  await connection();
  return (
    <html lang="en" className={`${barlow.variable} ${chakra.variable} ${mono.variable}`}>
      <body className="flex min-h-screen flex-col antialiased">
        <SiteHeader />
        <div className="flex-1">{children}</div>
        <footer className="mt-16 border-t border-border bg-surface/60">
          <div className="mx-auto flex max-w-6xl flex-col gap-6 px-6 py-10">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <LogoMark className="size-7" />
                <div>
                  <p className="font-display text-sm font-bold">Tacticians Arena</p>
                  <p className="text-xs text-muted">Compete Beyond Ranked.</p>
                </div>
              </div>
              <nav className="flex gap-6 text-sm text-muted">
                <a className="hover:text-foreground" href="/tournaments">
                  Tournaments
                </a>
                <a className="hover:text-foreground" href={`${LEGAL_SITE}/privacy.html`}>
                  Privacy
                </a>
                <a className="hover:text-foreground" href={`${LEGAL_SITE}/terms.html`}>
                  Terms
                </a>
              </nav>
            </div>
            {/* Riot requires this notice on every product that uses its API or assets. */}
            <p className="max-w-4xl text-xs leading-relaxed text-muted/80">
              Tacticians Arena isn&apos;t endorsed by Riot Games and doesn&apos;t reflect the views
              or opinions of Riot Games or anyone officially involved in producing or managing Riot
              Games properties. Riot Games, and all associated properties are trademarks or
              registered trademarks of Riot Games, Inc.
            </p>
            <p className="font-mono text-[11px] text-muted/60">
              {process.env.NEXT_PUBLIC_APP_VERSION ?? 'dev'}
              <FeedbackLink />
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}
