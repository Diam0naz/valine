"use client";

import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { createPortal } from "react-dom";
import { snapshotActive } from "@/lib/chart/snapshot";

/** An image ready to send: JPEG, base64 without the data: prefix, plus a preview URL. */
export type ChatAttachment = { id: string; mimeType: "image/jpeg"; data: string; preview: string; name: string };

export const MAX_ATTACHMENTS = 4;
const MAX_SIDE = 1600;
const ACCEPT = ["image/png", "image/jpeg", "image/webp"];

/** Downscale to at most 1600px and re-encode as JPEG so uploads stay small. */
export async function toAttachment(file: File): Promise<ChatAttachment> {
  if (!ACCEPT.includes(file.type) && !file.type.startsWith("image/")) throw new Error(`${file.name || "That file"} is not an image.`);
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const preview = canvas.toDataURL("image/jpeg", 0.85);
  return { id: crypto.randomUUID(), mimeType: "image/jpeg", data: preview.slice(preview.indexOf(",") + 1), preview, name: file.name || "pasted image" };
}

/**
 * Add images to a chat message: drop them, browse for them, paste them, or snapshot the active chart.
 * Images are staged here and only attached when the user confirms; Esc or a click outside cancels.
 */
export function AttachModal({
  open,
  initial,
  onClose,
  onConfirm,
  dropped,
}: {
  open: boolean;
  initial: ChatAttachment[];
  onClose: () => void;
  onConfirm: (images: ChatAttachment[]) => void;
  /** Files dragged onto the chat that opened this modal. */
  dropped?: File[];
}) {
  const [staged, setStaged] = useState<ChatAttachment[]>(initial);
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const stagedRef = useRef(staged);
  stagedRef.current = staged;

  // Start from what's already attached each time it opens.
  useEffect(() => {
    if (open) {
      setStaged(initial);
      setError(null);
      requestAnimationFrame(() => dialogRef.current?.focus());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const add = useCallback(async (files: File[]) => {
    setError(null);
    const images = files.filter((f) => f.type.startsWith("image/"));
    if (images.length < files.length) setError("Only images can be attached (PNG, JPEG or WebP).");
    if (!images.length) return;
    setReading((n) => n + images.length);
    const read = await Promise.all(images.map((f) => toAttachment(f).catch(() => null)));
    setReading((n) => n - images.length);
    const ok = read.filter((x): x is ChatAttachment => x !== null);
    if (ok.length < images.length) setError("Some images couldn't be read.");
    const next = [...stagedRef.current, ...ok];
    if (next.length > MAX_ATTACHMENTS) setError(`Up to ${MAX_ATTACHMENTS} images per message: kept the first ${MAX_ATTACHMENTS}.`);
    setStaged(next.slice(0, MAX_ATTACHMENTS));
  }, []);

  // Files dropped on the chat window arrive here.
  useEffect(() => {
    if (open && dropped?.length) void add(dropped);
  }, [open, dropped, add]);

  // Paste while open; Esc closes; Enter confirms.
  useEffect(() => {
    if (!open) return;
    const onPaste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])];
      if (files.length) {
        e.preventDefault();
        void add(files);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "Enter" && !e.shiftKey && staged.length && !reading) {
        e.preventDefault();
        onConfirm(staged);
      }
    };
    window.addEventListener("paste", onPaste);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, add, onClose, onConfirm, staged, reading]);

  if (!open || typeof document === "undefined") return null;
  const full = staged.length >= MAX_ATTACHMENTS;

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setOver(false);
    void add([...e.dataTransfer.files]);
  }

  function snap() {
    setError(null);
    if (full) return setError(`Up to ${MAX_ATTACHMENTS} images per message.`);
    try {
      const s = snapshotActive();
      if (!s) return setError("No chart on screen to snapshot.");
      setStaged((x) => [...x, { ...s, id: crypto.randomUUID(), name: "active chart" }].slice(0, MAX_ATTACHMENTS));
    } catch {
      setError("Couldn't capture the chart.");
    }
  }

  return createPortal(
    <div
      className="modal-backdrop"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      onDragOver={(e) => e.preventDefault()}
      onDrop={onDrop}
    >
      <div ref={dialogRef} className="modal attach-modal" role="dialog" aria-modal="true" aria-labelledby="attach-title" tabIndex={-1}>
        <div className="modal-head">
          <strong id="attach-title">Add images</strong>
          <span className="muted">charts, screenshots, photos · up to {MAX_ATTACHMENTS}</span>
          <button type="button" className="modal-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <div
          className={`dropzone${over ? " over" : ""}${full ? " full" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={onDrop}
          onClick={() => !full && fileRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => (e.key === " " || e.key === "Enter") && !full && (e.preventDefault(), fileRef.current?.click())}
        >
          <svg width="28" height="28" viewBox="0 0 24 24" aria-hidden>
            <path d="M12 16V4m0 0-4 4m4-4 4 4M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <strong>{full ? "That's the maximum for one message" : over ? "Drop to add" : "Drop images here"}</strong>
          {!full && (
            <span className="muted">
              or <span className="link-like">browse files</span> · paste with Ctrl+V
            </span>
          )}
          <input
            ref={fileRef}
            type="file"
            accept={ACCEPT.join(",")}
            multiple
            hidden
            onChange={(e) => {
              void add([...(e.target.files ?? [])]);
              e.target.value = "";
            }}
          />
        </div>

        <div className="attach-sources">
          <button type="button" className="tool-button" onClick={snap} disabled={full}>
            <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden>
              <path d="M2 5h2.5l1.2-1.8h4.6L11.5 5H14v8H2z" fill="none" stroke="currentColor" strokeWidth="1.2" />
              <circle cx="8" cy="9" r="2.3" fill="none" stroke="currentColor" strokeWidth="1.2" />
            </svg>
            Snapshot the active chart
          </button>
          <span className="muted">Tip: several timeframes of one token make a better read than one.</span>
        </div>

        {error && <p className="order-warning">{error}</p>}

        {(staged.length > 0 || reading > 0) && (
          <ul className="attach-grid">
            {staged.map((im) => (
              <li key={im.id}>
                {/* eslint-disable-next-line @next/next/no-img-element -- local data URL preview */}
                <img src={im.preview} alt={im.name} />
                <span className="attach-name">{im.name}</span>
                <button type="button" onClick={() => setStaged((s) => s.filter((x) => x.id !== im.id))} aria-label={`Remove ${im.name}`}>
                  ×
                </button>
              </li>
            ))}
            {Array.from({ length: reading }, (_, i) => (
              <li key={`r${i}`} className="reading">
                <span className="muted">reading…</span>
              </li>
            ))}
          </ul>
        )}

        <div className="modal-foot">
          <span className="muted">
            {staged.length}/{MAX_ATTACHMENTS} · images are resized to 1600px and sent only with your next message
          </span>
          <button type="button" className="dismiss" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="confirm" disabled={reading > 0 || (staged.length === 0 && initial.length === 0)} onClick={() => onConfirm(staged)}>
            {staged.length === 0 ? "Remove all" : `Attach ${staged.length} image${staged.length > 1 ? "s" : ""}`}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
