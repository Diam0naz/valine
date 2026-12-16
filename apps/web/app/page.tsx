import { Terminal } from "@/components/Terminal";
import { WalletPanel } from "@/components/WalletPanel";

export default function Home() {
  return (
    <main>
      <header>
        <h1>Valine</h1>
        <WalletPanel />
      </header>
      <Terminal />
    </main>
  );
}
