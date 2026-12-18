"use client";

import { offlineMessage } from "@/lib/offline/status";
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { describePlan, type Plan } from "@/lib/pulse/plans";
import { pulseDigest, usePulse } from "@/lib/pulse/store";
import type { TerminalAction } from "@/lib/terminal/model";
import { terminalSnapshot, useTerminal } from "@/lib/terminal/store";
import type { OrderDraft, Watch } from "@/lib/order-types";
import { runCommand } from "@/lib/terminal/commands";
import { snapshotActive } from "@/lib/chart/snapshot";
import type { OverlayRequest } from "@/lib/yield/model";
import { AttachModal, MAX_ATTACHMENTS, toAttachment, type ChatAttachment } from "./AttachModal";
import { ChatInput } from "./ChatInput";
import { OrderCard } from "./OrderCard";
import { OverlayCardFor } from "./yield/OverlayCard";
import { useTrading } from "./trading";
import { useWatchers } from "./watchers";


/** `model`, `preview` and `orders` are display-only: only role and content go back to the server. */
type Turn = {
  role: "user" | "assistant";
  content: string;
  model?: string;
  /** thumbnails of the images sent with this turn */
  previews?: string[];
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
const IMAGES_PROMPT = "Read these charts together: trend on each, key levels, where they agree or disagree, and what would prove the read wrong.";

/** The System 2 chat: sees the whole terminal and the Pulse with every message, and can drive both. */
export function Chat() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [images, setImages] = useState<ChatAttachment[]>([]);
  const [modal, setModal] = useState<{ open: boolean; dropped?: File[] }>({ open: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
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
      if (images.length >= MAX_ATTACHMENTS) return setNotice({ text: `Up to ${MAX_ATTACHMENTS} images per message.`, tone: "error" });
      setImages((x) => [...x, { ...shot, id: crypto.randomUUID(), name: "active chart" }]);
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
      case "pulse":
        usePulse.getState().setEnabled(r.on);
        setInput("");
        return setNotice({ text: `Pulse ${r.on ? "is watching" : "is off"}.`, tone: "ok" });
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
      const im = await toAttachment(file);
      setImages((x) => (x.length >= MAX_ATTACHMENTS ? x : [...x, im]));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't read that image.");
    }
  }

  async function send(text: string) {
    const content = text.trim() || (images.length > 1 ? IMAGES_PROMPT : images.length ? IMAGE_PROMPT : "");
    if (!content || busy) return;
    const sentImages = images;
    const next: Turn[] = [...turns, { role: "user", content, ...(sentImages.length && { previews: sentImages.map((i) => i.preview) }) }];
    setTurns(next);
    setInput("");
    setImages([]);
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          messages: next.map(({ role, content }) => ({ role, content })),
          ...(sentImages.length && { images: sentImages.map(({ mimeType, data }) => ({ mimeType, data })) }),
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
      if (data.plans?.length) usePulse.getState().addPlans(data.plans);
      const term = useTerminal.getState();
      if (data.actions?.length) term.apply(data.actions);
      else if (data.focus && data.focus !== term.panes[term.activePane]?.symbol) term.showToken(term.activePane, data.focus);
    } catch (err) {
      // Drop the unanswered user turn so the history stays user/assistant alternating.
      setTurns(turns);
      setInput(text);
      setImages(sentImages);
      setError(offlineMessage(err, "Your message is still in the box"));
    } finally {
      setBusy(false);
      requestAnimationFrame(() => endRef.current?.scrollIntoView({ behavior: "smooth" }));
    }
  }

  const sendRef = useRef(submit);
  sendRef.current = submit;
  useEffect(() => {
    const on = (e: Event) => {
      const { text, send: go } = (e as CustomEvent<{ text: string; send: boolean }>).detail;
      useTerminal.getState().setOpen("chat", true);
      if (go) sendRef.current(text);
      else setInput(text);
    };
    window.addEventListener(ASK_EVENT, on);
    return () => window.removeEventListener(ASK_EVENT, on);
  }, []);

  function onDragEnter(e: DragEvent) {
    if ([...e.dataTransfer.types].includes("Files") && !modal.open) setModal({ open: true });
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    const files = [...e.dataTransfer.files];
    if (files.length) setModal({ open: true, dropped: files });
  }

  function onPaste(e: ClipboardEvent) {
    if (modal.open) return; // the modal takes pastes while it's open
    const file = [...e.clipboardData.files].find((f) => f.type.startsWith("image/"));
    if (file) {
      e.preventDefault();
      void attach(file);
    }
  }

  return (
    <div
      className="chat"
      onDragEnter={onDragEnter}
      onDragOver={(e) => e.preventDefault()}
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
            <p className="empty">Ask about any Solana token, add chart screenshots with +, or type / for commands.</p>
          </div>
        )}
        {turns.map((t, i) => (
          <div key={i} className={`turn ${t.role}`}>
            <span className="turn-role">{t.role === "user" ? "You" : "Valine"}</span>
            {t.previews && (
              <div className="shots">
                {t.previews.map((src, k) => (
                  // eslint-disable-next-line @next/next/no-img-element -- local data URL
                  <img key={k} className="shot" src={src} alt={`Attached image ${k + 1}`} />
                ))}
              </div>
            )}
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
                Pulse armed: {describePlan(p)}. See Pulse.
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
      {images.length > 0 && (
        <div className="attachments">
          {images.map((im) => (
            <div key={im.id} className="attachment">
              {/* eslint-disable-next-line @next/next/no-img-element -- local data URL */}
              <img src={im.preview} alt={im.name} title={im.name} />
              <button type="button" onClick={() => setImages((x) => x.filter((y) => y.id !== im.id))} aria-label={`Remove ${im.name}`}>
                ×
              </button>
            </div>
          ))}
          {images.length < MAX_ATTACHMENTS && (
            <button type="button" className="attachment-add" onClick={() => setModal({ open: true })} aria-label="Add more images">
              +
            </button>
          )}
        </div>
      )}
      <AttachModal
        open={modal.open}
        initial={images}
        dropped={modal.dropped}
        onClose={() => setModal({ open: false })}
        onConfirm={(next) => {
          setImages(next);
          setModal({ open: false });
          requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".chat-box textarea")?.focus());
        }}
      />
      <ChatInput
        value={input}
        onChange={setInput}
        onSubmit={submit}
        onAttach={() => setModal({ open: true })}
        onSnap={snap}
        busy={busy}
        hasImage={images.length > 0}
      />
    </div>
  );
}
