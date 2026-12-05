import { test } from "node:test";
import assert from "node:assert/strict";
import { bitchuteId, parseCount, parseRumble, parseSubstack, statsFromJsonLd } from "./public-stats";

test("parseCount", () => {
  assert.equal(parseCount("1,234"), 1234);
  assert.equal(parseCount("12.5K"), 12500);
  assert.equal(parseCount("1.2M"), 1200000);
  assert.equal(parseCount("abc"), undefined);
});

test("JSON-LD interaction stats", () => {
  const html = `<script type="application/ld+json">[{"@type":"VideoObject","interactionStatistic":[
    {"@type":"InteractionCounter","interactionType":{"@type":"WatchAction"},"userInteractionCount":4321},
    {"@type":"InteractionCounter","interactionType":"https://schema.org/LikeAction","userInteractionCount":55}]}]</script>`;
  assert.deepEqual(statsFromJsonLd(html), { views: 4321, likes: 55 });
});

test("Rumble falls back to the '… views' text", () => {
  assert.equal(parseRumble(`<div class="media-description-info-views">2.3K views</div>`).views, 2300);
});

test("Substack reactions and comments", () => {
  const s = parseSubstack(`window._preloads = {"post":{"reaction_count":17,"comment_count":4,"restacks":2}}`);
  assert.deepEqual(s, { likes: 17, comments: 4, shares: 2 });
});

test("BitChute video id from link", () => {
  assert.equal(bitchuteId("https://www.bitchute.com/video/AbC123xYz/"), "AbC123xYz");
  assert.equal(bitchuteId("https://example.com/x"), undefined);
});
