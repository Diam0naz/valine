"use client";

import { cacheGet, cacheSet } from "./db";
import { useOffline } from "./status";

/** What a cached request returns: the data, when it was fetched, and whether it's the saved copy. */
export interface Cached<T> {
  data: T;
  at: number;
  stale: boolean;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * GET (or a read-only POST) with a fallback: on success the response is saved; when the network is
 * down, the request times out, or the server is failing (5xx, 429), the last saved copy is returned
 * with `stale: true` and the source is marked in the offline badge. A real refusal (other 4xx) is
 * not hidden behind old data: it throws.
 *
 * Never use for anything that moves money: quotes, orders and execution always go to the network.
 */
export async function cachedJson<T>(
  url: string,
  opts: { source: string; key?: string; init?: RequestInit; timeoutMs?: number },
): Promise<Cached<T>> {
  const key = `req:${opts.key ?? url}`;
  try {
    const res = await fetch(url, { ...opts.init, signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000) });
    const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
    if (!res.ok || body === null || (typeof body === "object" && body !== null && "error" in body && body.error)) {
      throw new HttpError(res.status, (body as { error?: string } | null)?.error ?? `HTTP ${res.status}`);
    }
    const at = Date.now();
    void cacheSet(key, body, at);
    useOffline.getState().markFresh(opts.source);
    return { data: body, at, stale: false };
  } catch (e) {
    const refused = e instanceof HttpError && e.status >= 400 && e.status < 500 && e.status !== 429 && e.status !== 408;
    if (refused) throw e;
    const hit = await cacheGet<T>(key);
    if (hit) {
      useOffline.getState().markStale(opts.source, hit.at);
      return { data: hit.value, at: hit.at, stale: true };
    }
    throw e;
  }
}

/** "saved 14:05" / "saved yesterday 22:10" for a stale note. */
export function savedAt(at: number): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const days = Math.floor((Date.now() - at) / 86_400_000);
  return days === 0 && new Date().getDate() === d.getDate() ? `saved ${time}` : days <= 1 ? `saved yesterday ${time}` : `saved ${d.toLocaleDateString()} ${time}`;
}
