"use client";

import { useState } from "react";
import { ChartPanel } from "@/components/chart/ChartPanel";
import { Chat } from "@/components/Chat";
import { Journal } from "@/components/Journal";

/** Chart beside the chat. The chat can point the chart at the token it is discussing. */
export function Terminal() {
  const [base, setBase] = useState("SOL");
  return (
    <div className="terminal">
      <div className="left">
        <ChartPanel base={base} onBaseChange={setBase} />
        <Journal />
      </div>
      <Chat onFocusToken={setBase} />
    </div>
  );
}
