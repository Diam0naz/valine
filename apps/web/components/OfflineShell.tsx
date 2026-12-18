"use client";

import { useEffect } from "react";

/**
 * Registers the service worker that keeps the app loadable offline, in production builds only.
 * In development it removes any worker left over from a production run on the same address, so
 * cached bundles never shadow code you're editing.
 */
export function OfflineShell() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    if (process.env.NODE_ENV === "production") {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    } else {
      void navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => void r.unregister()));
    }
  }, []);
  return null;
}
