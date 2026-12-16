"use client";

import { useRef, useState, type ClipboardEvent, type DragEvent, type FormEvent } from "react";
import type { ChartAction, ChartView } from "@/lib/chart/actions";
import type { OrderDraft, Watch } from "@/lib/order-types";
import { OrderCard } from "./OrderCard";
import { useTrading } from "./trading";
import { useWatchers } from "./watchers";

type Image = { mimeType: "image/jpeg"; data: string; preview: string };

/** `model`, `preview` and `orders` are display-only: only role and content go back to the server. */
type Turn = {
  role: "user" | "assistant";
  content: string;
  model?: string;
  preview?: string;
  orders?: OrderDraft[];
  watches?: Watch[];
};

const SUGGESTIONS = [
  "What's the SOL price right now?",
  "Tell me about JUP",
  "Buy $10 of SOL",
  "Do technical analysis on this chart",
  "Tell me if SOL drops 5% and have a $20 buy ready",
  "Review my trades",
];
const IMAGE_PROMPT = "Read this chart: trend, key levels, and what would prove the read wrong.";
const MAX_SIDE = 1600;

/** Downscale to at most 1600px and re-encode as JPEG so uploads stay small. */
async function toImage(file: File): Promise<Image> {
  if (!file.type.startsWith("image/")) throw new Error("That file is not an image.");
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const preview = canvas.toDataURL("image/jpeg", 0.85);
  return { mimeType: "image/jpeg", data: preview.slice(preview.indexOf(",") + 1), preview };
}

export function Chat({
  onFocusToken,
  chart,
  onChartActions,
}: {
  onFocusToken?: (symbol: string) => void;
  /** The chart on screen, so "this chart" means something to the model. */
  chart?: ChartView;
  onChartActions?: (actions: ChartAction[]) => void;
}) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [image, setImage] = useState<Image | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const { tradeContext, journalDigest } = useTrading();
  const { addWatches } = useWatchers();

  async function attach(file: File | undefined | null) {
    if (!file) return;
    try {
      setImage(await toImage(file));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't read that image.");
    }
  }

  async function send(text: string) {
    const content = text.trim() || (image ? IMAGE_PROMPT : "");
    if (!content || busy) return;
    const sentImage = image;
    const next: Turn[] = [...turns, { role: "user", content, preview: sentImage?.preview }];
    setTurns(next);
    setInput("");
    setImage(null);
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          messages: next.map(({ role, content }) => ({ role, content })),
          ...(sentImage && { image: { mimeType: sentImage.mimeType, data: sentImage.data } }),
          trade: tradeContext(),
          journal: journalDigest(),
          ...(chart && { chart }),
        }),
      });
      const data = (await res.json()) as {
        reply?: string;
        model?: string;
        focus?: string;
        orders?: OrderDraft[];
        watches?: Watch[];
        chartActions?: ChartAction[];
        error?: string;
      };
      if (!res.ok || !data.reply) throw new Error(data.error ?? `HTTP ${res.status}`);
      setTurns([
        ...next,
        { role: "assistant", content: data.reply, model: data.model, orders: data.orders, watches: data.watches },
      ]);
      if (data.watches?.length) addWatches(data.watches);
      if (data.chartActions?.length) onChartActions?.(data.chartActions);
      else if (data.focus) onFocusToken?.(data.focus);
    } catch (err) {
      // Drop the unanswered user turn so the history stays user/assistant alternating.
      setTurns(turns);
      setInput(text);
      setImage(sentImage);
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
      requestAnimationFrame(() => endRef.current?.scrollIntoView({ behavior: "smooth" }));
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void send(input);
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    void attach(e.dataTransfer.files[0]);
  }

  function onPaste(e: ClipboardEvent) {
    const file = [...e.clipboardData.files].find((f) => f.type.startsWith("image/"));
    if (file) {
      e.preventDefault();
      void attach(file);
    }
  }

  return (
    <section
      className={`chat${dragging ? " dragging" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <div className="log">
        {turns.length === 0 && (
          <>
            <div className="suggestions">
              {SUGGESTIONS.map((q) => (
                <button key={q} className="suggestion" onClick={() => void send(q)} disabled={busy}>
                  {q}
                </button>
              ))}
            </div>
            <p className="muted">Ask about any Solana token, or drop a chart screenshot here.</p>
          </>
        )}
        {turns.map((t, i) => (
          <div key={i} className={`turn ${t.role}`}>
            {t.preview && <img className="shot" src={t.preview} alt="Attached chart" />}
            <p>{t.content}</p>
            {t.model && <small className="model">{t.model}</small>}
            {t.watches?.map((w) => (
              <p key={w.id} className="watch-set">
                Watching {w.symbol} {w.direction} ${w.level}
                {w.order ? `, ${w.order.side} order ready when it fires` : ""}. See Watchers.
              </p>
            ))}
            {t.orders?.map((o) => <OrderCard key={o.id} draft={o} />)}
          </div>
        ))}
        {busy && <p className="turn assistant muted">Thinking…</p>}
        <div ref={endRef} />
      </div>
      {error && <p className="error">{error}</p>}
      {image && (
        <div className="attachment">
          <img src={image.preview} alt="Chart to send" />
          <button type="button" onClick={() => setImage(null)} aria-label="Remove image">
            ×
          </button>
        </div>
      )}
      <form onSubmit={onSubmit}>
        <button type="button" className="attach" onClick={() => fileRef.current?.click()} disabled={busy} title="Attach a chart screenshot">
          +
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          hidden
          onChange={(e) => {
            void attach(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onPaste={onPaste}
          placeholder={image ? "Add a question, or just send the chart…" : "Ask Valine…"}
          maxLength={4000}
          disabled={busy}
        />
        <button type="submit" disabled={busy || (!input.trim() && !image)}>
          Send
        </button>
      </form>
    </section>
  );
}
