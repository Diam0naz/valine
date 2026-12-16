import type { Metadata } from "next";
import type { ReactNode } from "react";
import { TradingProvider } from "@/components/trading";
import { WalletProviders } from "@/components/WalletProviders";
import { WatchersProvider, WatchToast } from "@/components/watchers";
import "./globals.css";

export const metadata: Metadata = {
  title: "Valine",
  description: "Valine: spot trading on Solana by chat. You sign every trade.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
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
