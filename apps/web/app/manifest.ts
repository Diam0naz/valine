import type { MetadataRoute } from "next";

/** The installable app (v1 plan: mobile-first PWA). Icons come from scripts/brand.py. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Valine",
    short_name: "Valine",
    description: "Understand the market, make your call, sign your trade. A Solana trading companion.",
    start_url: "/",
    display: "standalone",
    background_color: "#0b0b0b",
    theme_color: "#0b0b0b",
    icons: [
      { src: "/brand/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/brand/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/brand/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
