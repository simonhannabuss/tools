import { and, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/db";
import { env } from "../env";

/**
 * Once every platform for a post is finished (published, failed, or marked as posted by you),
 * start the retention clock on its video and thumbnail. The nightly job deletes them after MEDIA_RETENTION_DAYS.
 */
export async function maybeScheduleMediaDeletion(postId: string) {
  if (env.MEDIA_RETENTION_DAYS === 0) return;
  const targets = await db.select().from(schema.postTargets).where(eq(schema.postTargets.postId, postId));
  const done = targets.every((t) => t.status === "published" || t.status === "failed");
  if (!done) return; // assisted uploads keep the file until you've marked them as posted
  const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, postId));
  const ids = [post?.mediaId, post?.thumbnailMediaId].filter((x): x is string => Boolean(x));
  if (!ids.length) return;
  const deleteAfter = new Date(Date.now() + env.MEDIA_RETENTION_DAYS * 86_400_000);
  await db.update(schema.media).set({ deleteAfter }).where(and(inArray(schema.media.id, ids), isNull(schema.media.deleteAfter)));
}
