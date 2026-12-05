"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { requireUser } from "@/lib/auth/session";
import { enqueueMetricCheckpoints, enqueuePublish } from "@/lib/queue";
import { maybeScheduleMediaDeletion } from "@/lib/media/retention";
import { localParts, slotOf } from "@/insights/time";

/** Try a failed post again (e.g. after reconnecting the platform). The uploaded video is reused. */
export async function retry(formData: FormData) {
  await requireUser();
  const id = String(formData.get("targetId"));
  await db.update(schema.postTargets).set({ status: "scheduled", error: null, attempts: 0 }).where(eq(schema.postTargets.id, id));
  await enqueuePublish(id, null);
  revalidatePath("/posts");
}

/**
 * Assisted platforms (Rumble, BitChute, Substack): you uploaded it by hand — paste the link.
 * This marks it Published, starts stats checks (1h/24h/48h/7d) and starts the clean-up clock for the video file.
 */
export async function markPosted(formData: FormData) {
  await requireUser();
  const id = String(formData.get("targetId"));
  const url = String(formData.get("url") ?? "").trim();
  if (!/^https?:\/\/\S+$/i.test(url)) return;
  const [current] = await db.select().from(schema.postTargets).where(eq(schema.postTargets.id, id)).limit(1);
  if (!current) return;
  const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, current.postId)).limit(1);
  // Learn from when you actually posted it, not when the tool prepared it.
  const now = new Date();
  const local = localParts(now, post?.timezone ?? "Europe/Madrid");
  const practicalFactors = current.practicalFactors
    ? { ...current.practicalFactors, weekday: local.weekday, hour: local.hour, slot: slotOf(local.weekday, local.hour) }
    : current.practicalFactors;
  const [t] = await db
    .update(schema.postTargets)
    .set({ status: "published", remoteId: url, remoteUrl: url, publishedAt: now, error: null, practicalFactors })
    .where(eq(schema.postTargets.id, id))
    .returning();
  if (t) {
    await enqueueMetricCheckpoints(t.id);
    await maybeScheduleMediaDeletion(t.postId);
  }
  revalidatePath("/posts");
}

/** Type in numbers the tool can't read itself (e.g. Substack views). Counts in Insights like any other stats. */
export async function saveManualStats(formData: FormData) {
  await requireUser();
  const targetId = String(formData.get("targetId"));
  const checkpoint = ["24h", "48h", "7d"].includes(String(formData.get("checkpoint"))) ? String(formData.get("checkpoint")) : "48h";
  const n = (k: string) => {
    const v = String(formData.get(k) ?? "").replace(/[,\s]/g, "");
    return v === "" || Number.isNaN(Number(v)) ? undefined : Math.max(0, Math.round(Number(v)));
  };
  const values = { views: n("views"), likes: n("likes"), comments: n("comments") };
  if (values.views === undefined && values.likes === undefined && values.comments === undefined) return;
  await db
    .insert(schema.metricSnapshots)
    .values({ targetId, checkpoint, source: "manual", ...values })
    .onConflictDoUpdate({
      target: [schema.metricSnapshots.targetId, schema.metricSnapshots.checkpoint],
      set: { ...values, source: "manual", takenAt: new Date() },
    });
  revalidatePath("/posts");
}
