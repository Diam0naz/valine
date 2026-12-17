import type { Metadata } from "next";
import type { ReactNode } from "react";
import { TradingProvider } from "@/components/trading";
import { WalletProviders } from "@/components/WalletProviders";
import { WatchersProvider, WatchToast } from "@/components/watchers";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const sans = Geist({ subsets: ["latin"], variable: "--font-geist-sans" });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono" });

export const metadata: Metadata = {
  title: "Valine",
  description: "Valine: spot trading on Solana by chat. You sign every trade.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body>
        <WalletProviders>
          <TradingProvider>
            <WatchersProvider>
              {children}
              <WatchToast />
            </WatchersProvider>
          </TradingProvider>
        </WalletProviders>
      </body>
    </html>
  );
}
