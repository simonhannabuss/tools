"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { db, schema } from "@/db";
import { requireUser } from "@/lib/auth/session";
import { enqueuePublish } from "@/lib/queue";
import { env } from "@/lib/env";
import { adapter, isPlatform } from "@/platforms";
import { eq } from "drizzle-orm";
import { stat } from "node:fs/promises";
import { saveFrame } from "@/lib/media/probe";
import { absolutePath } from "@/lib/media/storage";

const input = z.object({
  kind: z.enum(["video", "text"]),
  title: z.string().max(200).optional(),
  body: z.string().max(10_000).default(""),
  tags: z.string().default(""),
  mediaId: z.string().uuid().optional().or(z.literal("").transform(() => undefined)),
  platforms: z.array(z.string()).min(1, "Pick at least one platform"),
  scheduledFor: z.string().optional(), // ISO string from the browser, empty = now
  locationName: z.string().optional(),
  latitude: z.coerce.number().optional(),
  longitude: z.coerce.number().optional(),
  thumbnailMode: z.enum(["none", "frame", "image"]).default("none"),
  thumbnailAt: z.coerce.number().min(0).default(1),
  thumbnailMediaId: z.string().uuid().optional().or(z.literal("").transform(() => undefined)),
});

export type CreatePostResult = { error: string } | undefined;

export async function createPost(formData: FormData): Promise<CreatePostResult> {
  await requireUser();
  const parsed = input.safeParse({
    ...Object.fromEntries(formData),
    platforms: formData.getAll("platforms").map(String),
  });
  if (!parsed.success) return { error: parsed.error.issues.map((i) => i.message).join(" ") };
  const d = parsed.data;

  const platforms = d.platforms.filter(isPlatform);
  if (d.kind === "video" && !d.mediaId) return { error: "Upload a video first." };
  const unsupported = platforms.filter((p) => !adapter(p).supports[d.kind]);
  if (unsupported.length) return { error: `Not available for ${d.kind} posts: ${unsupported.join(", ")}` };

  // Thumbnail: save the chosen frame as an image, or use the uploaded image.
  let thumbnailMediaId: string | null = null;
  if (d.kind === "video" && d.mediaId && d.thumbnailMode !== "none") {
    try {
      thumbnailMediaId = await resolveThumbnail(d.mediaId, d.thumbnailMode, d.thumbnailAt, d.thumbnailMediaId);
    } catch (err) {
      return { error: `Couldn't prepare the thumbnail: ${err instanceof Error ? err.message : err}` };
    }
  }

  const scheduledFor = d.scheduledFor ? new Date(d.scheduledFor) : null;
  if (scheduledFor && Number.isNaN(scheduledFor.getTime())) return { error: "Invalid date." };

  const [post] = await db
    .insert(schema.posts)
    .values({
      kind: d.kind,
      title: d.title || null,
      body: d.body,
      tags: d.tags.split(/[\s,]+/).filter(Boolean).map((t) => (t.startsWith("#") ? t : `#${t}`)),
      mediaId: d.mediaId ?? null,
      thumbnailMediaId,
      scheduledFor,
      timezone: env.DEFAULT_TIMEZONE,
      locationName: d.locationName || null,
      latitude: Number.isFinite(d.latitude) ? d.latitude : null,
      longitude: Number.isFinite(d.longitude) ? d.longitude : null,
    })
    .returning();

  const targets = await db
    .insert(schema.postTargets)
    .values(platforms.map((platform) => ({ postId: post.id, platform, status: "scheduled" as const })))
    .returning();

  for (const t of targets) await enqueuePublish(t.id, scheduledFor);
  redirect("/posts");
}

async function resolveThumbnail(videoId: string, mode: "frame" | "image", at: number, imageId?: string): Promise<string | null> {
  if (mode === "image") {
    if (!imageId) return null;
    const [img] = await db.select().from(schema.media).where(eq(schema.media.id, imageId)).limit(1);
    if (!img || !img.mimeType.startsWith("image/")) throw new Error("thumbnail image not found");
    return img.id;
  }
  const [video] = await db.select().from(schema.media).where(eq(schema.media.id, videoId)).limit(1);
  if (!video) throw new Error("video not found");
  const t = Math.min(at, Math.max(0, (video.durationSec ?? 1) - 0.1));
  const frame = await saveFrame(video.path, t);
  const { size } = await stat(absolutePath(frame.rel));
  const [row] = await db
    .insert(schema.media)
    .values({ originalName: "cover.jpg", path: frame.rel, mimeType: "image/jpeg", sizeBytes: size, width: frame.width, height: frame.height })
    .returning({ id: schema.media.id });
  return row.id;
}
