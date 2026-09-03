import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import { ServiceWorkerRegistrar } from "@/features/pwa/service-worker-registrar";
import { PREPAINT_SCRIPT } from "@/features/ui/prepaint-script";
import { DEFAULT_ACCENT, DEFAULT_THEME, THEME_COLORS } from "@/lib/settings/appearance";
import { Providers } from "./providers";
import "./globals.css";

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
  // A pinch-zoom during a set is always an accident on a phone-sized logger.
  maximumScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // The inline script changes the two data attributes before hydration, so
    // the server's defaults and the client's first render legitimately differ.
    <html
      lang="en"
      data-theme={DEFAULT_THEME}
      data-accent={DEFAULT_ACCENT}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: PREPAINT_SCRIPT }} />
      </head>
      <body className="antialiased">
        <ServiceWorkerRegistrar />
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
