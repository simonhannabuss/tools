/**
 * Background worker: publishes posts, pulls stats at fixed checkpoints, cleans up old media.
 * Run with `npm run worker` (its own container in docker-compose).
 */
import { UnrecoverableError, Worker, type Job } from "bullmq";
import { and, eq, isNull, lt } from "drizzle-orm";
import { db, schema } from "@/db";
import type { PracticalFactors } from "@/db/schema";
import { env } from "@/lib/env";
import { QUEUE, enqueueMetricCheckpoints, redis, scheduleMaintenance, type Checkpoint } from "@/lib/queue";
import { absolutePath, deleteMediaFile } from "@/lib/media/storage";
import { aspectOf } from "@/lib/media/probe";
import { createMediaLink } from "@/lib/media/signed-links";
import { maybeScheduleMediaDeletion } from "@/lib/media/retention";
import { accessTokenFor, accountRemoteId, adapter } from "@/platforms";
import { NotImplementedYet } from "@/platforms/types";
import { computeAstroFactors } from "@/astrology";
import { localParts, slotOf } from "@/insights/time";

const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);

// ---------------------------------------------------------------- publish

async function publish(job: Job<{ targetId: string }>) {
  const [row] = await db
    .select({ target: schema.postTargets, post: schema.posts, media: schema.media })
    .from(schema.postTargets)
    .innerJoin(schema.posts, eq(schema.posts.id, schema.postTargets.postId))
    .leftJoin(schema.media, eq(schema.media.id, schema.posts.mediaId))
    .where(eq(schema.postTargets.id, job.data.targetId))
    .limit(1);
  if (!row) throw new UnrecoverableError("target not found");
  const { target, post, media } = row;
  if (target.status === "published") return;

  const a = adapter(target.platform);
  const when = new Date();
  const local = localParts(when, post.timezone);

  // Practical and astrological factors, recorded separately at the moment of posting.
  const practical: PracticalFactors = {
    weekday: local.weekday,
    hour: local.hour,
    slot: slotOf(local.weekday, local.hour),
    platform: target.platform,
    kind: post.kind,
    durationSec: media?.durationSec ?? undefined,
    aspect: aspectOf(media?.width, media?.height),
    hookLength: post.body.split("\n")[0]?.length,
    topics: post.tags,
  };
  const [profile] = await db.select().from(schema.astroProfile).limit(1);
  const astro =
    post.latitude != null && post.longitude != null && profile?.usage !== "hidden"
      ? computeAstroFactors(when, { lat: post.latitude, lng: post.longitude, timeZone: post.timezone }, profile?.factors ?? undefined)
      : null;

  await db
    .update(schema.postTargets)
    .set({ status: "publishing", attempts: target.attempts + 1, practicalFactors: practical, astroFactors: astro, error: null })
    .where(eq(schema.postTargets.id, target.id));

  // Getting the platform key can fail (e.g. expired connection): mark the post Failed rather than leaving it "Publishing".
  let accessToken: string | null = null;
  let accountId: string | null = null;
  if (a.mode === "api") {
    try {
      accessToken = await accessTokenFor(target.platform);
      accountId = await accountRemoteId(target.platform);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return fail(target.id, `${a.name} connection problem — reconnect it in Connected accounts, then Retry. (${msg.slice(0, 200)})`);
    }
  }

  const [thumb] = post.thumbnailMediaId
    ? await db.select().from(schema.media).where(eq(schema.media.id, post.thumbnailMediaId)).limit(1)
    : [];

  const input = {
    kind: post.kind,
    title: post.title,
    caption: target.captionOverride ?? post.body,
    tags: post.tags,
    options: target.options ?? {},
    media: media
      ? {
          id: media.id,
          absPath: absolutePath(media.path),
          mimeType: media.mimeType,
          sizeBytes: media.sizeBytes,
          durationSec: media.durationSec,
          width: media.width,
          height: media.height,
        }
      : null,
    accessToken,
    accountRemoteId: accountId,
    publicMediaUrl: () => (media ? createMediaLink(media.id) : ""),
    thumbnail:
      thumb && !thumb.deletedAt
        ? { absPath: absolutePath(thumb.path), mimeType: thumb.mimeType, sizeBytes: thumb.sizeBytes, publicUrl: () => createMediaLink(thumb.id) }
        : null,
  };

  const errors = a.validate(input).filter((i) => i.level === "error");
  if (errors.length) return fail(target.id, errors.map((e) => e.message).join(" "));
  if (a.mode === "api" && !input.accessToken) {
    await db
      .update(schema.postTargets)
      .set({ status: "needs_user", error: `${a.name} isn't connected (or the connection expired). Reconnect it.` })
      .where(eq(schema.postTargets.id, target.id));
    return;
  }

  try {
    const res = await a.publish(input);
    if (res.status === "published") {
      await db
        .update(schema.postTargets)
        .set({ status: "published", remoteId: res.remoteId, remoteUrl: res.remoteUrl ?? null, publishedAt: new Date(), error: res.note ?? null })
        .where(eq(schema.postTargets.id, target.id));
      await enqueueMetricCheckpoints(target.id);
      log("published", a.name, res.remoteUrl ?? res.remoteId);
    } else {
      await db
        .update(schema.postTargets)
        .set({ status: "needs_user", handoffUrl: res.handoffUrl, remoteId: res.remoteId ?? null, error: res.note ?? null })
        .where(eq(schema.postTargets.id, target.id));
      log("needs user", a.name);
    }
    await maybeScheduleMediaDeletion(post.id);
  } catch (err) {
    if (err instanceof NotImplementedYet) return fail(target.id, err.message);
    const last = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    await db
      .update(schema.postTargets)
      .set({ status: last ? "failed" : "scheduled", error: String(err instanceof Error ? err.message : err) })
      .where(eq(schema.postTargets.id, target.id));
    throw err; // BullMQ retries with backoff
  }
}

async function fail(targetId: string, message: string) {
  await db.update(schema.postTargets).set({ status: "failed", error: message }).where(eq(schema.postTargets.id, targetId));
  throw new UnrecoverableError(message);
}


// ---------------------------------------------------------------- metrics

async function snapshot(job: Job<{ targetId: string; checkpoint: Checkpoint }>) {
  const [target] = await db.select().from(schema.postTargets).where(eq(schema.postTargets.id, job.data.targetId));
  if (!target?.remoteId) return;
  const a = adapter(target.platform);
  if (!a.fetchStats) return;
  // Assisted platforms read the public page of the link you pasted; API platforms use their key.
  const token = a.mode === "assisted" ? "" : await accessTokenFor(target.platform);
  if (token === null) throw new Error(`${a.name} not connected`);
  const s = await a.fetchStats(target.remoteId, token);
  const source = a.mode === "assisted" ? "public_page" : "api";
  await db
    .insert(schema.metricSnapshots)
    .values({ targetId: target.id, checkpoint: job.data.checkpoint, source, ...s })
    .onConflictDoUpdate({
      target: [schema.metricSnapshots.targetId, schema.metricSnapshots.checkpoint],
      set: { ...s, takenAt: new Date() },
    });
  log("stats", a.name, job.data.checkpoint, s.views ?? "?", "views");
}

// ---------------------------------------------------------------- maintenance

async function nightly() {
  const expired = await db
    .select()
    .from(schema.media)
    .where(and(lt(schema.media.deleteAfter, new Date()), isNull(schema.media.deletedAt)));
  for (const m of expired) {
    await deleteMediaFile(m.path);
    if (m.thumbnailPath) await deleteMediaFile(m.thumbnailPath);
    await db.update(schema.media).set({ deletedAt: new Date() }).where(eq(schema.media.id, m.id));
  }
  // Keep connections alive (Instagram tokens must be refreshed before they expire)
  for (const acc of await db.select().from(schema.accounts)) {
    try {
      await accessTokenFor(acc.platform);
    } catch (err) {
      log("token refresh failed", acc.platform, err instanceof Error ? err.message : err);
    }
  }
  // Pending-2FA and expired sessions
  await db.delete(schema.sessions).where(lt(schema.sessions.expiresAt, new Date()));
  log("nightly: deleted", expired.length, "expired media files");
}

// ---------------------------------------------------------------- start

const connection = redis();
const workers = [
  new Worker(QUEUE.publish, publish, { connection, concurrency: 2 }),
  new Worker(QUEUE.metrics, snapshot, { connection, concurrency: 4 }),
  new Worker(QUEUE.maintenance, nightly, { connection }),
];
for (const w of workers) w.on("failed", (job, err) => log("job failed", w.name, job?.id, err.message));

await scheduleMaintenance();
log("worker started");

const shutdown = async () => {
  await Promise.all(workers.map((w) => w.close()));
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

