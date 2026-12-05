import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { getSession } from "@/lib/auth/session";
import { frameJpeg } from "@/lib/media/probe";

export const dynamic = "force-dynamic";

/** GET /api/media/<video id>/frame?t=12.5 → a JPEG preview of that moment (not saved). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await getSession();
  if (!s?.session.twoFactorPassed) return new Response("Not signed in", { status: 401 });
  const { id } = await params;
  const t = Number(new URL(req.url).searchParams.get("t") ?? "1");
  const [m] = await db.select().from(schema.media).where(eq(schema.media.id, id)).limit(1);
  if (!m || m.deletedAt || !m.mimeType.startsWith("video/")) return new Response("Not found", { status: 404 });
  const at = Math.min(Math.max(0, Number.isFinite(t) ? t : 1), Math.max(0, (m.durationSec ?? 1) - 0.1));
  try {
    const jpg = await frameJpeg(m.path, at);
    return new Response(new Uint8Array(jpg), { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=600" } });
  } catch {
    return new Response("Couldn't read that frame", { status: 500 });
  }
}
