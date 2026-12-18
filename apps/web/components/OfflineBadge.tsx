"use client";

import { useEffect } from "react";
import { savedAt } from "@/lib/offline/fetch";
import { useOffline } from "@/lib/offline/status";

/**
 * Menubar badge: OFFLINE when the browser has no network, SAVED DATA when some of the screen is the
 * last saved copy (a source is down). The tooltip lists what's saved and from when. Also keeps the
 * online flag in step with the browser.
 */
export function OfflineBadge() {
  const online = useOffline((s) => s.online);
  const stale = useOffline((s) => s.stale);
  const setOnline = useOffline((s) => s.setOnline);

  useEffect(() => {
    setOnline(navigator.onLine);
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, [setOnline]);

  const entries = Object.entries(stale).sort((a, b) => a[1] - b[1]);
  if (online && !entries.length) return null;
  const detail = entries.length ? entries.map(([k, at]) => `${k}: ${savedAt(at)}`).join("\n") : "Nothing saved to show yet.";
  return (
    <span
      className={`offline-badge ${online ? "saved" : "off"}`}
      title={online ? `Some sources aren't answering. Showing saved data:\n${detail}` : `No network. Showing what was saved on this device:\n${detail}\nTrading is paused until you're back online.`}
      role="status"
    >
      {online ? "Saved data" : "Offline"}
    </span>
  );
}
