import { getSolPrice } from "@valine/price";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(await getSolPrice());
  } catch (err) {
    const message = err instanceof Error ? err.message : "Price lookup failed";
    return Response.json({ error: message }, { status: 502 });
  }
}
