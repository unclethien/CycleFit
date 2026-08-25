import type { MetadataRoute } from "next";

/**
 * Web app manifest (PWA.md §1).
 *
 * `display: "standalone"` is not cosmetic: it is what puts the app in iOS's
 * Home-Screen storage context, which is the documented exemption from Safari's
 * 7-day script-writable-storage cap. A bookmarked Safari tab gets no such
 * exemption, so the entire offline guarantee rests on this value.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "CycleFit",
    short_name: "CycleFit",
    description: "Offline-first workout tracker with 14-day training cycles.",
    start_url: "/today",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#0b0f14",
    theme_color: "#0b0f14",
    icons: [
      {
        src: "/icons/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
