import { stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { getSession } from "@/lib/auth/session";
import { absolutePath } from "@/lib/media/storage";

export const dynamic = "force-dynamic";

/**
 * Your own uploads, for signed-in use only: thumbnail previews and "Download video" for assisted posting.
 * Supports byte ranges so videos can be scrubbed in the browser. Add ?download=1 to save the file.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await getSession();
  if (!s?.session.twoFactorPassed) return new Response("Not signed in", { status: 401 });
  const { id } = await params;
  const [m] = await db.select().from(schema.media).where(eq(schema.media.id, id)).limit(1);
  if (!m || m.deletedAt) return new Response("Not found", { status: 404 });

  const abs = absolutePath(m.path);
  const { size } = await stat(abs);
  const url = new URL(req.url);
  const headers: Record<string, string> = {
    "content-type": m.mimeType,
    "accept-ranges": "bytes",
    "cache-control": "private, max-age=3600",
  };
  if (url.searchParams.get("download")) headers["content-disposition"] = `attachment; filename="${encodeURIComponent(m.originalName)}"`;

  const range = req.headers.get("range")?.match(/bytes=(\d*)-(\d*)/);
  if (range) {
    const start = range[1] ? Number(range[1]) : 0;
    const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    return new Response(Readable.toWeb(createReadStream(abs, { start, end })) as ReadableStream, {
      status: 206,
      headers: { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) },
    });
  }
  return new Response(Readable.toWeb(createReadStream(abs)) as ReadableStream, { headers: { ...headers, "content-length": String(size) } });
}
