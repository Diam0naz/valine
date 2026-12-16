import { Chat } from "@/components/Chat";
import { WalletPanel } from "@/components/WalletPanel";

export default function Home() {
  return (
    <main>
      <header>
        <h1>Valine</h1>
        <WalletPanel />
      </header>
      <Chat />
    </main>
  );
}
