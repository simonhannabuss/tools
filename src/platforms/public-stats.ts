/**
 * Reading view/like counts from the PUBLIC page of a post on Rumble, BitChute or Substack
 * (those sites have no stats API). Checked only 4 times per post (1h, 24h, 48h, 7d).
 * These sites change their pages from time to time — if a reader stops working, numbers can
 * still be typed in by hand on the Calendar & queue page.
 */
import type { Stats } from "./types";

const UA = "SimonsTools/1.0 (personal stats check; +https://simonhannabuss.co.uk/tools/privacy)";

/** "1,234" → 1234, "12.5K" → 12500, "1.2M" → 1200000 */
export function parseCount(raw: string): number | undefined {
  const m = raw.trim().replace(/,/g, "").match(/^(\d+(?:\.\d+)?)\s*([kKmM])?$/);
  if (!m) return undefined;
  const n = Number(m[1]) * (m[2] ? (m[2].toLowerCase() === "k" ? 1_000 : 1_000_000) : 1);
  return Number.isFinite(n) ? Math.round(n) : undefined;
}

/** schema.org interactionStatistic in JSON-LD (used by Rumble and many video pages). */
export function statsFromJsonLd(html: string): Stats {
  const out: Stats = {};
  const blocks = html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(visit);
    const o = node as Record<string, unknown>;
    const stat = o.interactionStatistic;
    for (const s of Array.isArray(stat) ? stat : stat ? [stat] : []) {
      const type = JSON.stringify((s as Record<string, unknown>).interactionType ?? "");
      const count = Number((s as Record<string, unknown>).userInteractionCount);
      if (!Number.isFinite(count)) continue;
      if (/WatchAction/.test(type)) out.views ??= count;
      else if (/LikeAction/.test(type)) out.likes ??= count;
      else if (/CommentAction/.test(type)) out.comments ??= count;
      else if (/ShareAction/.test(type)) out.shares ??= count;
    }
    Object.values(o).forEach(visit);
  };
  for (const b of blocks) {
    try {
      visit(JSON.parse(b[1]));
    } catch {
      /* ignore broken JSON-LD */
    }
  }
  return out;
}

export function parseRumble(html: string): Stats {
  const s = statsFromJsonLd(html);
  if (s.views === undefined) {
    const m = html.match(/([\d.,]+\s*[KkMm]?)\s*views/);
    if (m) s.views = parseCount(m[1]);
  }
  if (s.likes === undefined) {
    const m = html.match(/data-rumble-likes=["']?([\d.,]+[KkMm]?)/) ?? html.match(/"rumble_votes":\{"num_votes_up":(\d+)/);
    if (m) s.likes = parseCount(m[1]);
  }
  return s;
}

export function parseSubstack(html: string): Stats {
  const n = (re: RegExp) => {
    const m = html.match(re);
    return m ? Number(m[1]) : undefined;
  };
  // Substack doesn't show views publicly — only reactions, comments and restacks.
  return {
    likes: n(/"reaction_count":(\d+)/),
    comments: n(/"comment_count":(\d+)/),
    shares: n(/"restacks":(\d+)/) ?? n(/"restack_count":(\d+)/),
  };
}

export function bitchuteId(url: string): string | undefined {
  return url.match(/bitchute\.com\/(?:video|embed)\/([\w-]+)/)?.[1];
}

async function getPage(url: string): Promise<string> {
  const res = await fetch(url, { headers: { "user-agent": UA, accept: "text/html" }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`page returned ${res.status}`);
  return res.text();
}

const empty = (s: Stats) => Object.values(s).every((v) => v === undefined);

export async function rumbleStats(url: string): Promise<Stats> {
  const s = parseRumble(await getPage(url));
  if (empty(s)) throw new Error("couldn't find the numbers on the Rumble page (layout may have changed)");
  return s;
}

export async function bitchuteStats(url: string): Promise<Stats> {
  const id = bitchuteId(url);
  if (id) {
    // BitChute's site loads its counters from this endpoint.
    try {
      const res = await fetch("https://api.bitchute.com/api/beta/video/counts", {
        method: "POST",
        headers: { "user-agent": UA, "content-type": "application/json" },
        body: JSON.stringify({ video_id: id }),
        signal: AbortSignal.timeout(20_000),
      });
      if (res.ok) {
        const j = (await res.json()) as { view_count?: number; like_count?: number };
        if (j.view_count !== undefined || j.like_count !== undefined) return { views: j.view_count, likes: j.like_count };
      }
    } catch {
      /* fall back to the page */
    }
  }
  const s = statsFromJsonLd(await getPage(url));
  if (empty(s)) throw new Error("couldn't find the numbers on the BitChute page (layout may have changed)");
  return s;
}

export async function substackStats(url: string): Promise<Stats> {
  const s = parseSubstack(await getPage(url));
  if (empty(s)) throw new Error("couldn't find the numbers on the Substack page");
  return s;
}
