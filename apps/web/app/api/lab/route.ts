import { runLab } from "@/lib/lab/run";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** The Lab's backtests; the logic lives in lib/lab/run so the chat's run_backtest tool shares it. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const r = await runLab(body);
  return Response.json(r.json, { status: r.status });
}
