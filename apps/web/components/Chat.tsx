"use client";

import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { describePlan, type Plan } from "@/lib/jev/plans";
import { pulseDigest, useJev } from "@/lib/jev/store";
import type { TerminalAction } from "@/lib/terminal/model";
import { terminalSnapshot, useTerminal } from "@/lib/terminal/store";
import type { OrderDraft, Watch } from "@/lib/order-types";
import { runCommand } from "@/lib/terminal/commands";
import { snapshotActive } from "@/lib/chart/snapshot";
import type { OverlayRequest } from "@/lib/yield/model";
import { ChatInput } from "./ChatInput";
import { OrderCard } from "./OrderCard";
import { OverlayCardFor } from "./yield/OverlayCard";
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
  plans?: Plan[];
  overlays?: OverlayRequest[];
};

/** A line under the log from a local command (no model call): a result, an error or the help list. */
type Notice = { text: string; tone: "ok" | "error" | "help" };
const DRAFT_KEY = "valine.chat.draft";

/** Other windows (feed, pulse) hand the chat a question with this event. `send: false` only fills the box. */
export const ASK_EVENT = "valine:ask";
export function ask(text: string, send = true) {
  window.dispatchEvent(new CustomEvent(ASK_EVENT, { detail: { text, send } }));
}

const SUGGESTIONS = [
  "/analyze",
  "/yield SPYx $1000",
  "What's the SOL price right now?",
  "Tell me about JUP",
  "Buy $10 of SOL",
  "Do technical analysis on this chart and draw it",
  "Brief me: what's moving in the feed?",
  "Watch SOL, JUP, BONK and WIF on a 4-chart grid",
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

/** The System 2 chat: sees the whole terminal and Jev's pulse with every message, and can drive both. */
export function Chat() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [image, setImage] = useState<Image | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const { tradeContext, journalDigest } = useTrading();
  const { addWatches } = useWatchers();

  // The draft survives a reload.
  useEffect(() => {
    const d = localStorage.getItem(DRAFT_KEY);
    if (d) setInput(d);
  }, []);
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        if (input) localStorage.setItem(DRAFT_KEY, input);
        else localStorage.removeItem(DRAFT_KEY);
      } catch {
        /* storage blocked */
      }
    }, 300);
    return () => clearTimeout(t);
  }, [input]);

  function snap() {
    try {
      const shot = snapshotActive();
      if (!shot) return setNotice({ text: "No chart on screen to attach.", tone: "error" });
      setImage(shot);
      setNotice(null);
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : "Couldn't capture the chart.", tone: "error" });
    }
  }

  /** What the input submits: a /command runs here or becomes a prompt; anything else is sent as typed. */
  function submit(raw: string) {
    const term = useTerminal.getState();
    const r = runCommand(raw, { activePane: term.activePane, activeSymbol: term.panes[term.activePane]?.symbol });
    if (!r) return void send(raw);
    setNotice(null);
    switch (r.kind) {
      case "prompt":
        return void send(r.text);
      case "actions":
        term.apply(r.actions);
        setInput("");
        return setNotice({ text: r.note, tone: "ok" });
      case "jev":
        useJev.getState().setEnabled(r.on);
        setInput("");
        return setNotice({ text: `Jev ${r.on ? "is watching" : "is off"}.`, tone: "ok" });
      case "local":
        setInput("");
        if (r.op === "clear") return setTurns([]);
        if (r.op === "snap") return snap();
        return setNotice({ text: r.text ?? "", tone: "help" });
      case "error":
        return setNotice({ text: r.text, tone: "error" });
    }
  }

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
          terminal: terminalSnapshot(),
          pulse: pulseDigest(),
        }),
      });
      const data = (await res.json()) as {
        reply?: string;
        model?: string;
        focus?: string;
        orders?: OrderDraft[];
        watches?: Watch[];
        actions?: TerminalAction[];
        plans?: Plan[];
        overlays?: OverlayRequest[];
        error?: string;
      };
      if (!res.ok || !data.reply) throw new Error(data.error ?? `HTTP ${res.status}`);
      setTurns([
        ...next,
        {
          role: "assistant",
          content: data.reply,
          model: data.model,
          orders: data.orders,
          watches: data.watches,
          plans: data.plans,
          overlays: data.overlays,
        },
      ]);
      if (data.watches?.length) addWatches(data.watches);
      if (data.plans?.length) useJev.getState().addPlans(data.plans);
      const term = useTerminal.getState();
      if (data.actions?.length) term.apply(data.actions);
      else if (data.focus && data.focus !== term.panes[term.activePane]?.symbol) term.showToken(term.activePane, data.focus);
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

  const sendRef = useRef(send);
  sendRef.current = send;
  useEffect(() => {
    const on = (e: Event) => {
      const { text, send: go } = (e as CustomEvent<{ text: string; send: boolean }>).detail;
      useTerminal.getState().setOpen("chat", true);
      if (go) void sendRef.current(text);
      else setInput(text);
    };
    window.addEventListener(ASK_EVENT, on);
    return () => window.removeEventListener(ASK_EVENT, on);
  }, []);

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
    <div
      className={`chat${dragging ? " dragging" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
      onPaste={onPaste}
    >
      <div className="log">
        {turns.length === 0 && (
          <div className="chat-intro">
            <p className="label">Try</p>
            <div className="suggestions">
              {SUGGESTIONS.map((q) => (
                <button key={q} className="suggestion" onClick={() => submit(q)} disabled={busy}>
                  {q}
                </button>
              ))}
            </div>
            <p className="empty">Ask about any Solana token, drop a chart screenshot here, or type / for commands.</p>
          </div>
        )}
        {turns.map((t, i) => (
          <div key={i} className={`turn ${t.role}`}>
            <span className="turn-role">{t.role === "user" ? "You" : "Valine"}</span>
            {t.preview && <img className="shot" src={t.preview} alt="Attached chart" />}
            <p>{t.content}</p>
            {t.model && <small className="model">{t.model}</small>}
            {t.watches?.map((w) => (
              <p key={w.id} className="watch-set">
                Watching {w.symbol} {w.direction} ${w.level}
                {w.order ? `, ${w.order.side} order ready when it fires` : ""}. See Watchers.
              </p>
            ))}
            {t.plans?.map((p) => (
              <p key={p.id} className="watch-set">
                Jev armed: {describePlan(p)}. See Pulse.
              </p>
            ))}
            {t.orders?.map((o) => <OrderCard key={o.id} draft={o} />)}
            {t.overlays?.map((o) => (
              <OverlayCardFor key={o.id} token={o.token} positionUsd={o.positionUsd} ltv={o.ltv} highlight={o.kind} />
            ))}
          </div>
        ))}
        {busy && (
          <div className="turn assistant thinking">
            <span className="turn-role">Valine</span>
            <p>
              Thinking<span className="dots" aria-hidden />
            </p>
          </div>
        )}
        <div ref={endRef} />
      </div>
      {error && <p className="error">{error}</p>}
      {notice && (
        <div className={`chat-notice ${notice.tone}`}>
          {notice.tone === "help" ? <pre>{notice.text}</pre> : <span>{notice.text}</span>}
          <button type="button" className="link" onClick={() => setNotice(null)} aria-label="Dismiss">
            ×
          </button>
        </div>
      )}
      {image && (
        <div className="attachment">
          <img src={image.preview} alt="Chart to send" />
          <button type="button" onClick={() => setImage(null)} aria-label="Remove image">
            ×
          </button>
        </div>
      )}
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
      <ChatInput
        value={input}
        onChange={setInput}
        onSubmit={submit}
        onAttach={() => fileRef.current?.click()}
        onSnap={snap}
        busy={busy}
        hasImage={!!image}
      />
    </div>
  );
}
