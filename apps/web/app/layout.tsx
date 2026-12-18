import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { TradingProvider } from "@/components/trading";
import { WalletProviders } from "@/components/WalletProviders";
import { OfflineShell } from "@/components/OfflineShell";
import { WatchersProvider, WatchToast } from "@/components/watchers";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const sans = Geist({ subsets: ["latin"], variable: "--font-geist-sans" });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono" });

const description = "Understand the market, make your call, sign your trade. A Solana trading companion that never trades for you.";

export const metadata: Metadata = {
  // Absolute URLs for the share image; set NEXT_PUBLIC_SITE_URL in production.
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000"),
  title: { default: "Valine", template: "%s · Valine" },
  description,
  applicationName: "Valine",
  openGraph: { title: "Valine", description, siteName: "Valine", type: "website" },
  twitter: { card: "summary_large_image", title: "Valine", description },
};

export const viewport: Viewport = { themeColor: "#0b0b0b" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body>
        <WalletProviders>
          <TradingProvider>
            <WatchersProvider>
              {children}
              <WatchToast />
              <OfflineShell />
            </WatchersProvider>
          </TradingProvider>
        </WalletProviders>
      </body>
    </html>
  );
}
