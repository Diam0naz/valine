"use client";

import { cachedJson } from "@/lib/offline/fetch";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { applyMention, completeSlash, filterMentions, mentionAt, type Mention, type SlashCommand } from "@/lib/terminal/commands";
import { chartKey } from "@/lib/terminal/model";
import { useTerminal } from "@/lib/terminal/store";
import { yieldBookNow } from "@/lib/yield/store";

const HISTORY_KEY = "valine.chat.history";
const HISTORY_MAX = 50;

/* Feed tokens for $ mentions: fetched once, the first time a mention menu opens. */
let feedSymbols: string[] = [];
let feedLoading = false;
function loadFeedSymbols(onDone: () => void) {
  if (feedLoading || feedSymbols.length) return;
  feedLoading = true;
  cachedJson<{ shelves?: { tokens: { symbol: string }[] }[] }>("/api/feed", { source: "Feed" })
    .then(({ data: d }) => {
      feedSymbols = [...new Set((d.shelves ?? []).flatMap((s) => s.tokens.map((t) => t.symbol)))];
      onDone();
    })
    .catch(() => {})
    .finally(() => (feedLoading = false));
}

function readHistory(): string[] {
  try {
    const h = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
    return Array.isArray(h) ? h.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Everything @ and $ can point at: tokens on screen, in the watchlist, the feed and the yield book; panes; drawings. */
function useMentionSources(open: boolean): Mention[] {
  const panes = useTerminal((s) => s.panes);
  const layout = useTerminal((s) => s.layout);
  const watchlist = useTerminal((s) => s.watchlist);
  const drawings = useTerminal((s) => s.drawings);
  const [, bump] = useState(0);
  useEffect(() => {
    if (open) loadFeedSymbols(() => bump((n) => n + 1));
  }, [open]);

  return useMemo(() => {
    if (!open) return [];
    const visible = panes.slice(0, layout === "4" ? 4 : layout === "1" ? 1 : 2);
    const out: Mention[] = [];
    visible.forEach((p, i) => out.push({ label: `pane${i + 1}`, insert: `pane ${i + 1} (${p.symbol} ${p.timeframe})`, hint: `${p.symbol} ${p.timeframe}`, group: "pane" }));
    visible.forEach((p) =>
      (drawings[chartKey(p.symbol)] ?? []).slice(-12).forEach((d) => {
        if (d.tool === "pen") return;
        const name = d.text || d.tool;
        out.push({
          label: `${p.symbol}:${name}`,
          insert: `drawing ${d.id} (${d.author === "agent" ? "agent's" : "my"} ${d.tool}${d.text ? ` "${d.text}"` : ""} on ${p.symbol})`,
          hint: `${d.author === "agent" ? "AI " : ""}${d.tool} @ ${d.points[0]?.price.toPrecision(5) ?? ""}`,
          group: "drawing",
        });
      }),
    );
    const book = yieldBookNow();
    const tokens = [...visible.map((p) => p.symbol), ...watchlist, ...feedSymbols, ...(book?.assets.map((a) => a.symbol) ?? [])];
    for (const t of new Set(tokens)) out.push({ label: t, insert: `$${t}`, group: "token", hint: book?.assets.some((a) => a.symbol === t) ? "stock token" : undefined });
    return out;
  }, [open, panes, layout, watchlist, drawings]);
}

/**
 * The chat box: a textarea that grows, Enter to send and Shift+Enter for a new line, a / command
 * menu, @ and $ mentions, ↑/↓ through what you've sent, Esc to close a menu or clear, and a button
 * that attaches a picture of the active chart.
 */
export function ChatInput({
  value,
  onChange,
  onSubmit,
  onAttach,
  onSnap,
  busy,
  hasImage,
}: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: (text: string) => void;
  onAttach: () => void;
  onSnap: () => void;
  busy: boolean;
  hasImage: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const [sel, setSel] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const history = useRef<string[]>([]);
  const histPos = useRef<number>(-1);
  const stash = useRef("");

  useEffect(() => {
    history.current = readHistory();
  }, []);

  const slash = completeSlash(value);
  const mention = mentionAt(value, caret);
  const sources = useMentionSources(!!mention);
  const mentions = mention ? filterMentions(mention.trigger, mention.query, sources) : [];
  const menuKey = slash.length ? `/${value}` : mention ? `${mention.trigger}${mention.start}` : null;
  const menu: (SlashCommand | Mention)[] = menuKey && dismissed !== menuKey ? (slash.length ? slash : mentions) : [];
  const usage = /^\/([a-z]+)\s/i.exec(value)?.[1];
  const usageHint = usage ? completeSlash(`/${usage}`).find((c) => c.name === usage.toLowerCase()) : undefined;

  useEffect(() => setSel(0), [menuKey]);

  // Grow with the text, up to the CSS max-height.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);

  // "/" or Ctrl/Cmd+K anywhere focuses the chat box (unless typing somewhere else).
  useEffect(() => {
    const on = (e: globalThis.KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
      const k = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k";
      if (k || (!typing && e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey)) {
        e.preventDefault();
        useTerminal.getState().setOpen("chat", true);
        requestAnimationFrame(() => {
          ref.current?.focus();
          if (!k && !ref.current?.value) onChange("/");
        });
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [onChange]);

  function set(text: string, at = text.length) {
    onChange(text);
    requestAnimationFrame(() => {
      ref.current?.setSelectionRange(at, at);
      setCaret(at);
    });
  }

  function choose(item: SlashCommand | Mention) {
    if ("name" in item) return set(`/${item.name} `);
    if (!mention) return;
    const r = applyMention(value, mention, item);
    set(r.text, r.caret);
  }

  function submit() {
    const text = value.trim();
    if ((!text && !hasImage) || busy) return;
    if (text) {
      history.current = [text, ...history.current.filter((h) => h !== text)].slice(0, HISTORY_MAX);
      try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(history.current));
      } catch {
        /* storage full or blocked */
      }
    }
    histPos.current = -1;
    onSubmit(value);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return;
    if (menu.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setSel((s) => (s + (e.key === "ArrowDown" ? 1 : menu.length - 1)) % menu.length);
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        // A complete command name with Enter runs it (e.g. "/brief"); otherwise Enter picks.
        const exact = slash.length === 1 && value.slice(1).toLowerCase() === slash[0]!.name;
        if (!(e.key === "Enter" && exact)) {
          e.preventDefault();
          choose(menu[sel] ?? menu[0]!);
          return;
        }
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setDismissed(menuKey);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      if (value) set("");
      else ref.current?.blur();
      return;
    }
    // History: ↑ on the first line, ↓ on the last.
    const el = e.currentTarget;
    const firstLine = !value.slice(0, el.selectionStart).includes("\n");
    const lastLine = !value.slice(el.selectionEnd).includes("\n");
    if (e.key === "ArrowUp" && firstLine && history.current.length) {
      if (histPos.current === -1) stash.current = value;
      const next = Math.min(histPos.current + 1, history.current.length - 1);
      if (next !== histPos.current) {
        e.preventDefault();
        histPos.current = next;
        set(history.current[next]!);
      }
    } else if (e.key === "ArrowDown" && lastLine && histPos.current >= 0) {
      e.preventDefault();
      histPos.current -= 1;
      set(histPos.current === -1 ? stash.current : history.current[histPos.current]!);
    }
  }

  return (
    <div className="chat-input">
      {menu.length > 0 && (
        <ul className="chat-menu" role="listbox">
          {menu.map((item, i) => {
            const isCmd = "name" in item;
            return (
              <li
                key={isCmd ? item.name : `${item.group}:${item.label}`}
                role="option"
                aria-selected={i === sel}
                className={i === sel ? "on" : ""}
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(item);
                }}
                onMouseEnter={() => setSel(i)}
              >
                {isCmd ? (
                  <>
                    <span className="cmd">{item.usage}</span>
                    <span className="muted">{item.hint}</span>
                  </>
                ) : (
                  <>
                    <span className={`tag ${item.group}`}>{item.group}</span>
                    <span className="cmd">{item.label}</span>
                    {item.hint && <span className="muted">{item.hint}</span>}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div className="chat-box">
        <button type="button" className="attach" onClick={onAttach} disabled={busy} title="Add images: drop, browse, paste or snapshot">
          +
        </button>
        <button type="button" className="attach" onClick={onSnap} disabled={busy} title="Attach the active chart (/snap)">
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
            <path d="M2 5h2.5l1.2-1.8h4.6L11.5 5H14v8H2z" fill="none" stroke="currentColor" strokeWidth="1.2" />
            <circle cx="8" cy="9" r="2.3" fill="none" stroke="currentColor" strokeWidth="1.2" />
          </svg>
        </button>
        <textarea
          ref={ref}
          rows={1}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            setCaret(e.target.selectionStart);
            setDismissed(null);
            histPos.current = -1;
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
          placeholder={hasImage ? "Add a question, or just send the chart…" : "Ask Valine…  / for commands, $ for tokens, @ for panes"}
          maxLength={4000}
          disabled={busy}
          aria-label="Message Valine"
        />
        <button type="button" className="send" onClick={submit} disabled={busy || (!value.trim() && !hasImage)}>
          Send
        </button>
      </div>
      <p className="chat-hint muted">{usageHint ? `${usageHint.usage} · ${usageHint.hint}` : "Enter to send · Shift+Enter new line · ↑ history · / or Ctrl+K to focus"}</p>
    </div>
  );
}
