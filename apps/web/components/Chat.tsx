"use client";

import { offlineMessage } from "@/lib/offline/status";
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { describePlan, type Plan } from "@/lib/pulse/plans";
import { pulseDigest, usePulse } from "@/lib/pulse/store";
import type { TerminalAction } from "@/lib/terminal/model";
import { terminalSnapshot, useTerminal } from "@/lib/terminal/store";
import type { OrderDraft, Watch } from "@/lib/order-types";
import { runCommand } from "@/lib/terminal/commands";
import { snapshotActive, snapshotPane } from "@/lib/chart/snapshot";
import type { ChatPicture, CurvePoint } from "@/lib/chat-pictures";
import type { LabRunRecord } from "@/lib/lab/log";
import { useLab } from "@/lib/lab/store";
import { describeCustom, parseCustom, type CustomSpec } from "@/lib/lab/rules";
import { noteFromText, notesFromJournal, notesFromLabLog, recall } from "@/lib/memory/graph";
import { useMemory } from "@/lib/memory/store";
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
  /** the user's own rules this reply saved to the Lab */
  rules?: CustomSpec[];
  /** notes this reply kept on the device */
  notes?: string[];
  /** pictures under a reply: chart snapshots taken here, and backtest curves */
  pictures?: Shown[];
};

/** A picture as shown: a snapshot becomes an image; a curve is drawn here. */
type Shown = { kind: "image"; src: string; caption: string } | Extract<ChatPicture, { kind: "curve" }>;

/** Messages sent with each question: the recent end, starting with the user (the server takes at most 40). */
const SENT_TURNS = 30;
function recent<T extends { role: string }>(turns: T[]): T[] {
  let out = turns.slice(-SENT_TURNS);
  while (out.length > 1 && out[0]!.role !== "user") out = out.slice(1);
  return out;
}

/** The Lab as the chat sees it: how many variants this device tried, and the newest strategy log entries. */
function labDigest() {
  const { trials, log } = useLab.getState();
  return { trials: trials.length, log: log.slice(0, 30).map(({ key: _k, ...rest }) => rest) };
}

/** Wait for the chart to draw what the reply just changed before taking its picture. */
const nextPaint = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 120))));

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
  const { tradeContext, journalDigest, journal } = useTrading();

  // The conversation survives a reload: its words, kept on the device (lib/memory/store).
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    const saved = useMemory.getState().turns;
    if (saved.length) setTurns((t) => (t.length ? t : saved));
  }, []);
  useEffect(() => {
    if (!restored.current) return;
    useMemory.getState().setTurns(turns.map(({ role, content, model }) => ({ role, content, ...(model && { model }) })));
  }, [turns]);

  /** The two or three notes that bear on this message, from the graph on the device. No model call. */
  function memoryFor(text: string): string[] {
    const term = useTerminal.getState();
    const symbol = term.panes[term.activePane]?.symbol;
    const notes = [...useMemory.getState().notes, ...notesFromJournal(journal), ...notesFromLabLog(useLab.getState().log)];
    return recall(notes, { text, tokens: symbol ? [symbol] : [] }, Date.now()).map((n) => n.text);
  }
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
          messages: recent(next).map(({ role, content }) => ({ role, content })),
          memory: memoryFor(content),
          ...(sentImages.length && { images: sentImages.map(({ mimeType, data }) => ({ mimeType, data })) }),
          trade: tradeContext(),
          journal: journalDigest(),
          terminal: terminalSnapshot(),
          pulse: pulseDigest(),
          lab: labDigest(),
        }),
      });
      // A timeout page from the host isn't JSON: treat it like any other failed answer.
      const data = (await res.json().catch(() => ({}))) as {
        reply?: string;
        model?: string;
        free?: boolean;
        focus?: string;
        orders?: OrderDraft[];
        watches?: Watch[];
        actions?: TerminalAction[];
        plans?: Plan[];
        overlays?: OverlayRequest[];
        labRuns?: LabRunRecord[];
        labRules?: unknown[];
        notes?: { text?: unknown; tags?: unknown }[];
        pictures?: ChatPicture[];
        error?: string;
      };
      if (!res.ok || !data.reply) {
        throw new Error(
          data.error ??
            (res.status === 504
              ? "The assistant took too long to answer. Your message is still in the box, so try again."
              : "The assistant couldn't answer just now. Your message is still in the box, so try again in a moment."),
        );
      }
      // Chat backtests count toward the luck check and go in the strategy log, like the Lab's own.
      for (const run of data.labRuns ?? []) {
        useLab.getState().addTrials(run.trialKeys);
        if (run.log) useLab.getState().logIdea(run.log);
      }
      // Rules the chat built from the user's words or picture go in the Lab's My rules, checked again here.
      const rules: CustomSpec[] = [];
      for (const raw of data.labRules ?? []) {
        const c = parseCustom(raw);
        if ("error" in c) continue;
        useLab.getState().saveCustom(c);
        rules.push(c);
      }
      // Notes the user asked the chat to keep go in the device memory, in their words.
      const kept: string[] = [];
      for (const raw of data.notes ?? []) {
        const tags = Array.isArray(raw.tags) ? raw.tags.filter((t): t is string => typeof t === "string") : [];
        const n = typeof raw.text === "string" ? noteFromText(raw.text, Date.now(), tags) : null;
        if (!n) continue;
        useMemory.getState().addNotes([n]);
        kept.push(n.text);
      }
      // Chart changes go on screen first, so a picture of the chart shows what the reply drew.
      const term = useTerminal.getState();
      if (data.actions?.length) term.apply(data.actions);
      else if (data.focus && data.focus !== term.panes[term.activePane]?.symbol) term.showToken(term.activePane, data.focus);
      const pictures: Shown[] = [];
      for (const p of data.pictures ?? []) {
        if (p.kind === "curve") pictures.push(p);
        else {
          await nextPaint();
          const shot = snapshotPane(p.pane);
          if (shot) pictures.push({ kind: "image", src: shot.preview, caption: p.caption });
        }
      }
      setTurns([
        ...next,
        {
          role: "assistant",
          content: data.reply,
          model: data.model && data.free === false ? `${data.model} · paid` : data.model,
          orders: data.orders,
          watches: data.watches,
          plans: data.plans,
          overlays: data.overlays,
          ...(rules.length && { rules }),
          ...(kept.length && { notes: kept }),
          ...(pictures.length && { pictures }),
        },
      ]);
      if (data.watches?.length) addWatches(data.watches);
      if (data.plans?.length) usePulse.getState().addPlans(data.plans);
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
            {t.pictures?.map((p, k) =>
              p.kind === "image" ? (
                <figure key={k} className="chat-picture">
                  {/* eslint-disable-next-line @next/next/no-img-element -- local data URL */}
                  <img src={p.src} alt={p.caption} />
                  <figcaption>{p.caption}</figcaption>
                </figure>
              ) : (
                <figure key={k} className="chat-picture">
                  <strong>{p.title}</strong>
                  <CurveSvg rule={p.rule} hold={p.hold} />
                  <figcaption>
                    <span className="lab-key rule" /> the rule <span className="lab-key hold" /> holding · {p.caption}
                  </figcaption>
                </figure>
              ),
            )}
            {t.model && <small className="model">{t.model}</small>}
            {t.watches?.map((w) => (
              <p key={w.id} className="watch-set">
                Watching {w.symbol} {w.direction} ${w.level}
                {w.order ? `, ${w.order.side} order ready when it fires` : ""}. See Watchers.
              </p>
            ))}
            {t.notes?.map((n) => (
              <p key={n} className="watch-set">
                Noted on this device: {n}{" "}
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    const term = useTerminal.getState();
                    term.setActivityTab("coach");
                    term.setOpen("activity", true);
                  }}
                >
                  See what Valine remembers
                </button>
              </p>
            ))}
            {t.rules?.map((r) => (
              <p key={r.name} className="watch-set">
                Saved to your Lab: <strong>{r.name}</strong>. {describeCustom(r)}{" "}
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    const term = useTerminal.getState();
                    term.setActivityTab("lab");
                    term.setOpen("activity", true);
                  }}
                >
                  Open Lab
                </button>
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

/** A backtest's account value against holding, as the Lab draws it, with where each ended. */
function CurveSvg({ rule, hold }: { rule: CurvePoint[]; hold: CurvePoint[] }) {
  if (rule.length < 2) return null;
  const all = [...rule, ...hold];
  const t0 = Math.min(...all.map((p) => p.time));
  const t1 = Math.max(...all.map((p) => p.time));
  const lo = Math.min(...all.map((p) => p.value));
  const hi = Math.max(...all.map((p) => p.value));
  const x = (t: number) => ((t - t0) / (t1 - t0 || 1)) * 100;
  const y = (v: number) => 40 - ((v - lo) / (hi - lo || 1)) * 38 - 1;
  const pts = (line: CurvePoint[]) => line.map((p) => x(p.time) + "," + y(p.value)).join(" ");
  const end = (line: CurvePoint[]) => (line.length ? "$" + Math.round(line[line.length - 1]!.value).toLocaleString("en-US") : "—");
  return (
    <div className="lab-curve">
      <svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-label={"$10,000 became " + end(rule) + " with the rule and " + end(hold) + " holding"}>
        <polyline points={pts(hold)} className="hold" fill="none" vectorEffect="non-scaling-stroke" />
        <polyline points={pts(rule)} className="rule" fill="none" vectorEffect="non-scaling-stroke" />
      </svg>
      <span className="muted">
        $10,000 became {end(rule)} with the rule, {end(hold)} holding
      </span>
    </div>
  );
}
