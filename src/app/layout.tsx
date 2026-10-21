import type { Metadata, Viewport } from "next";
import { Mona_Sans } from "next/font/google";
import type { ReactNode } from "react";

import { ServiceWorkerRegistrar } from "@/features/pwa/service-worker-registrar";
import { Prepaint } from "@/features/ui/prepaint";
import { DEFAULT_ACCENT, DEFAULT_THEME, THEME_COLORS } from "@/lib/settings/appearance";
import { Providers } from "./providers";
import "./globals.css";

/**
 * The world's typeface, self-hosted by next/font: fetched once at build time,
 * served from this origin and precached with the app shell, so an offline cold
 * start draws the same letters. `swap` keeps text visible on the system stack
 * until it loads. Exposed as a variable the world's `--nx-font` reads.
 */
const monaSans = Mona_Sans({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-mona-sans",
});

export const metadata: Metadata = {
  title: {
    default: "CycleFit",
    template: "%s · CycleFit",
  },
  description: "Offline-first workout tracker with 14-day training cycles.",
  applicationName: "CycleFit",
  appleWebApp: {
    capable: true,
    title: "CycleFit",
    statusBarStyle: "black-translucent",
    // The launch image for the iPhone 16 and 15 portrait, drawn from
    // assets/splash.svg. iOS picks a launch image by exact screen size, so any
    // other device matches no query and launches on the manifest colour.
    startupImage: [
      {
        url: "/icons/apple-splash-1179x2556.png",
        media:
          "(device-width: 393px) and (device-height: 852px) and (-webkit-device-pixel-ratio: 3) and (orientation: portrait)",
      },
    ],
  },
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    // PWA.md §1: iOS does not honour the manifest icons array the way Chrome
    // does — the apple-touch-icon link is still required for a decent
    // Home Screen icon.
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }],
  },
};

export const viewport: Viewport = {
  themeColor: THEME_COLORS[DEFAULT_THEME],
  width: "device-width",
  initialScale: 1,
  // No `maximumScale` and no `userScalable: false`: capping the scale blocks
  // pinch-zoom, which people who cannot read the small text rely on. A stray
  // pinch mid-set is the lesser cost; double-tap zoom is already off through
  // `touch-action: manipulation` on the body, and focus zoom through 16px
  // fields (`--nx-fs-input`).
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // The inline script changes the two data attributes before hydration, so
    // the server's defaults and the client's first render legitimately differ.
    <html
      lang="en"
      className={monaSans.variable}
      data-theme={DEFAULT_THEME}
      data-accent={DEFAULT_ACCENT}
      suppressHydrationWarning
    >
      <head>
        <Prepaint />
      </head>
      <body className="antialiased">
        <ServiceWorkerRegistrar />
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
