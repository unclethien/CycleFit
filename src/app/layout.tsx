import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import { ServiceWorkerRegistrar } from "@/features/pwa/service-worker-registrar";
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
  themeColor: "#0b0f14",
  width: "device-width",
  initialScale: 1,
  // A pinch-zoom during a set is always an accident on a phone-sized logger.
  maximumScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="antialiased">
        <ServiceWorkerRegistrar />
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
