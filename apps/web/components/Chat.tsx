"use client";

import { useRef, useState, type FormEvent } from "react";

/** `model` is display-only: it is never sent back to the server. */
type Turn = { role: "user" | "assistant"; content: string; model?: string };

const SUGGESTION = "What's the SOL price right now?";

export function Chat() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  async function send(text: string) {
    const content = text.trim();
    if (!content || busy) return;
    const next: Turn[] = [...turns, { role: "user", content }];
    setTurns(next);
    setInput("");
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: next.map(({ role, content }) => ({ role, content })) }),
      });
      const data = (await res.json()) as { reply?: string; model?: string; error?: string };
      if (!res.ok || !data.reply) throw new Error(data.error ?? `HTTP ${res.status}`);
      setTurns([...next, { role: "assistant", content: data.reply, model: data.model }]);
    } catch (err) {
      // Drop the unanswered user turn so the history stays user/assistant alternating.
      setTurns(turns);
      setInput(content);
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

  return (
    <section className="chat">
      <div className="log">
        {turns.length === 0 && (
          <button className="suggestion" onClick={() => void send(SUGGESTION)} disabled={busy}>
            {SUGGESTION}
          </button>
        )}
        {turns.map((t, i) => (
          <div key={i} className={`turn ${t.role}`}>
            <p>{t.content}</p>
            {t.model && <small className="model">{t.model}</small>}
          </div>
        ))}
        {busy && <p className="turn assistant muted">Thinking…</p>}
        <div ref={endRef} />
      </div>
      {error && <p className="error">{error}</p>}
      <form onSubmit={onSubmit}>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask Valine…"
          maxLength={4000}
          disabled={busy}
        />
        <button type="submit" disabled={busy || !input.trim()}>
          Send
        </button>
      </form>
    </section>
  );
}
