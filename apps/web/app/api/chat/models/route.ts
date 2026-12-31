import { routerStatus } from "@/lib/chat";

export const dynamic = "force-dynamic";

/** Which chat models this server can use and how the router ranks them now. Names only, never keys. */
export async function GET() {
  return Response.json(await routerStatus());
}
