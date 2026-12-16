"use client";

import { useState } from "react";
import { ChartPanel } from "@/components/chart/ChartPanel";
import { Chat } from "@/components/Chat";

/** Chart beside the chat. The chat can point the chart at the token it is discussing. */
export function Terminal() {
  const [base, setBase] = useState("SOL");
  return (
    <div className="terminal">
      <ChartPanel base={base} onBaseChange={setBase} />
      <Chat onFocusToken={setBase} />
    </div>
  );
}
