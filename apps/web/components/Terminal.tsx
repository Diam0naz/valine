"use client";

import { useCallback, useState } from "react";
import { ChartPanel } from "@/components/chart/ChartPanel";
import { Chat } from "@/components/Chat";
import { Journal } from "@/components/Journal";
import { WatchersPanel } from "@/components/WatchersPanel";
import type { Study } from "@/lib/chart/analysis";
import type { AgentLevel, ChartAction } from "@/lib/chart/actions";
import type { Timeframe } from "@/lib/chart/types";

/**
 * Chart beside the chat. The chat sees which pair and timeframe are on screen, and can switch
 * them, draw levels and add indicators (chart actions, applied here in order).
 */
export function Terminal() {
  const [base, setBase] = useState("SOL");
  const [tf, setTf] = useState<Timeframe>("1h");
  const [levels, setLevels] = useState<AgentLevel[]>([]);
  const [studies, setStudies] = useState<Study[]>([]);

  const clearAnalysis = useCallback(() => {
    setLevels([]);
    setStudies([]);
  }, []);

  const applyChartActions = useCallback((actions: ChartAction[]) => {
    for (const a of actions) {
      // A new pair makes the old levels meaningless.
      if (a.clear || a.symbol) {
        setLevels([]);
        setStudies([]);
      }
      if (a.symbol) setBase(a.symbol);
      if (a.timeframe) setTf(a.timeframe);
      if (a.levels) setLevels((cur) => [...cur, ...a.levels!].slice(-12));
      if (a.studies) {
        setStudies((cur) => {
          const next = [...cur];
          for (const s of a.studies!) {
            if (!next.some((n) => n.type === s.type && n.period === s.period)) next.push(s);
          }
          return next.slice(-5);
        });
      }
    }
  }, []);

  return (
    <div className="terminal">
      <div className="left">
        <ChartPanel
          base={base}
          onBaseChange={(b) => {
            setBase(b);
            setLevels([]);
          }}
          tf={tf}
          onTfChange={setTf}
          agentLevels={levels}
          studies={studies}
          onRemoveStudy={(i) => setStudies((cur) => cur.filter((_, j) => j !== i))}
          onClearAnalysis={clearAnalysis}
        />
        <WatchersPanel />
        <Journal />
      </div>
      <Chat onFocusToken={setBase} chart={{ symbol: base, timeframe: tf }} onChartActions={applyChartActions} />
    </div>
  );
}
