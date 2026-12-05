import { desc, inArray } from "drizzle-orm";
import { db, schema } from "@/db";
import { adapter } from "@/platforms";
import { env } from "@/lib/env";
import { withBase } from "@/lib/base-path";
import { CopyButton } from "./copy-button";
import { markPosted, retry, saveManualStats } from "./actions";

const fmt = (d: Date | null) =>
  d
    ? new Intl.DateTimeFormat("en-GB", { timeZone: env.DEFAULT_TIMEZONE, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(d)
    : "Now";

const STATUS: Record<string, string> = {
  draft: "Draft",
  scheduled: "Scheduled",
  publishing: "Publishing",
  published: "Published",
  needs_user: "Needs you",
  failed: "Failed",
};

const small = { padding: "4px 10px", fontSize: 12 } as const;
const numberInput = { width: 90, padding: "6px 8px", border: "1px solid #cbd5e1", borderRadius: 6, font: "inherit", fontSize: 13 } as const;

export default async function PostsPage() {
  const posts = await db.select().from(schema.posts).orderBy(desc(schema.posts.createdAt)).limit(50);
  const targets = posts.length
    ? await db.select().from(schema.postTargets).where(inArray(schema.postTargets.postId, posts.map((p) => p.id)))
    : [];
  const snaps = targets.length
    ? await db.select().from(schema.metricSnapshots).where(inArray(schema.metricSnapshots.targetId, targets.map((t) => t.id)))
    : [];
  const mediaIds = posts.flatMap((p) => [p.mediaId, p.thumbnailMediaId]).filter((x): x is string => Boolean(x));
  const media = mediaIds.length ? await db.select().from(schema.media).where(inArray(schema.media.id, mediaIds)) : [];
  const fileOk = (id: string | null) => Boolean(id && media.find((m) => m.id === id && !m.deletedAt));

  // Latest numbers for a platform post (7d beats 48h beats 24h beats 1h).
  const order = ["7d", "48h", "24h", "1h"];
  const latest = (targetId: string) =>
    snaps.filter((s) => s.targetId === targetId).sort((a, b) => order.indexOf(a.checkpoint) - order.indexOf(b.checkpoint))[0];

  const needsYou = targets.filter((t) => t.status === "needs_user");

  return (
    <>
      <h1>Calendar &amp; queue</h1>
      <p className="sub">Week and month calendar views come next — this is the queue.</p>

      {needsYou.length > 0 && (
        <div className="card">
          <h2>Needs you</h2>
          {needsYou.map((t) => {
            const post = posts.find((p) => p.id === t.postId)!;
            const a = adapter(t.platform);
            const caption = t.captionOverride ?? post.body;
            return (
              <div key={t.id} style={{ borderTop: "1px solid var(--border)", padding: "14px 0" }}>
                <div className="row" style={{ padding: 0 }}>
                  <span className="grow">
                    <strong>{a.name}</strong> — {post.title ?? post.body.slice(0, 60)}
                    <br />
                    <span className="muted">{t.error ?? "Ready for you to post. Copy the details, upload, then paste the link below."}</span>
                  </span>
                  {t.handoffUrl && (
                    <a className="btn" href={t.handoffUrl} target="_blank" rel="noreferrer">
                      Open {a.name}
                    </a>
                  )}
                </div>

                {a.mode === "assisted" && (
                  <>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 10 }}>
                      {post.kind === "video" && fileOk(post.mediaId) && (
                        <a className="btn secondary" style={small} href={withBase(`/api/media/${post.mediaId}/file?download=1`)}>
                          ⬇ Download video
                        </a>
                      )}
                      {fileOk(post.thumbnailMediaId) && (
                        <a className="btn secondary" style={small} href={withBase(`/api/media/${post.thumbnailMediaId}/file?download=1`)}>
                          ⬇ Thumbnail
                        </a>
                      )}
                      {post.title && <CopyButton text={post.title} label="title" />}
                      <CopyButton text={caption} label={post.kind === "video" ? "description" : "post"} />
                      {post.tags.length > 0 && <CopyButton text={post.tags.join(" ")} label="tags" />}
                    </div>
                    <form action={markPosted} style={{ display: "flex", gap: 6, marginTop: 10 }}>
                      <input type="hidden" name="targetId" value={t.id} />
                      <input name="url" type="text" placeholder={`Paste the ${a.name} link once it's live`} required style={{ flex: 1 }} />
                      <button className="btn" style={small}>Mark as posted</button>
                    </form>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="card">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Post</th>
              <th>Platforms</th>
            </tr>
          </thead>
          <tbody>
            {posts.map((p) => (
              <tr key={p.id}>
                <td style={{ whiteSpace: "nowrap" }}>{fmt(p.scheduledFor ?? p.createdAt)}</td>
                <td>
                  <strong>{p.title ?? p.body.split("\n")[0].slice(0, 80)}</strong>
                  <br />
                  <span className="muted">
                    {p.kind === "video" ? "Short video" : "Text post"}
                    {p.thumbnailMediaId ? " · custom thumbnail" : ""}
                  </span>
                </td>
                <td>
                  {targets
                    .filter((t) => t.postId === p.id)
                    .map((t) => {
                      const s = latest(t.id);
                      return (
                        <div key={t.id} style={{ padding: "4px 0" }}>
                          <div className="row" style={{ padding: 0 }}>
                            <span style={{ minWidth: 90 }}>{adapter(t.platform).name}</span>
                            <span className={`pill ${t.status}`}>{STATUS[t.status]}</span>
                            {t.remoteUrl && <a href={t.remoteUrl} target="_blank" rel="noreferrer">View</a>}
                            {s && (s.views != null || s.likes != null) && (
                              <span className="muted">
                                {s.views != null ? `${s.views.toLocaleString("en-GB")} views` : ""}
                                {s.likes != null ? ` · ${s.likes.toLocaleString("en-GB")} likes` : ""} ({s.checkpoint}
                                {s.source === "manual" ? ", typed in" : ""})
                              </span>
                            )}
                            {(t.status === "failed" ||
                              (t.status === "needs_user" && adapter(t.platform).mode === "api") ||
                              (t.status === "publishing" && Date.now() - (p.scheduledFor ?? p.createdAt).getTime() > 20 * 60 * 1000)) && (
                              <form action={retry}>
                                <input type="hidden" name="targetId" value={t.id} />
                                <button className="btn secondary" style={small}>Retry</button>
                              </form>
                            )}
                          </div>
                          {(t.status === "failed" || t.status === "published") && t.error && <div className="muted">{t.error}</div>}
                          {t.status === "published" && (
                            <details>
                              <summary className="muted" style={{ cursor: "pointer" }}>Add numbers yourself</summary>
                              <form action={saveManualStats} style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginTop: 6 }}>
                                <input type="hidden" name="targetId" value={t.id} />
                                <input name="views" inputMode="numeric" placeholder="Views" style={numberInput} />
                                <input name="likes" inputMode="numeric" placeholder="Likes" style={numberInput} />
                                <input name="comments" inputMode="numeric" placeholder="Comments" style={numberInput} />
                                <select name="checkpoint" defaultValue="48h" style={{ width: "auto", padding: "6px 8px" }}>
                                  <option value="24h">after 1 day</option>
                                  <option value="48h">after 2 days</option>
                                  <option value="7d">after 7 days</option>
                                </select>
                                <button className="btn secondary" style={small}>Save</button>
                              </form>
                            </details>
                          )}
                        </div>
                      );
                    })}
                </td>
              </tr>
            ))}
            {!posts.length && (
              <tr>
                <td colSpan={3} className="muted">Nothing yet — make your first post.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
