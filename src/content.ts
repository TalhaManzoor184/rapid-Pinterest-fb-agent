import { config } from './config.js';
import { complete, research, type Source } from './llm.js';
import type { HistoryEntry } from './history.js';
import { BRAND_RULES, CATEGORIES, FOCUS_CATEGORY, FORMATS, WEEKDAY_CATEGORIES, pickById, type Category, type Format } from './guide.js';

export type PostType = 'photo' | 'reel';

export interface Plan { category: Category; format: Format; keywords?: string[] }

export interface Post {
  pillar: string;        // category id (kept as "pillar" for history compatibility)
  format: string;
  idea: string;
  topic: string;
  headline: string;      // big text on image / reel hook
  subline: string;
  bullets: string[];     // 3 short points on image
  details: string[];     // one supporting line per bullet (reel tip scenes)
  cta: string;           // category CTA (reel end card)
  caption: string;       // FB post body (no URL, no hashtags)
  hashtags: string[];    // without '#'
  pinTitle: string;      // Pinterest title (≤100)
  igCaption: string;     // Instagram caption (no URL; 'link in bio')
  link: string;          // landing page for this post
  keywords: string[];    // target search keywords used
  pinDescription: string; // Pinterest description (≤500, keyword-rich, no URL)
  imagePrompt: string;   // used only in IMAGE_MODE=gemini
  sources?: Source[];    // research sources (trending category)
}

const TZ = process.env.CONTENT_TZ || 'Asia/Karachi';
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function localDay(now = new Date()): number {
  return DAYS.indexOf(new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' }).format(now));
}

function lastUsedIndex(history: HistoryEntry[], key: (h: HistoryEntry) => string | undefined) {
  const m = new Map<string, number>();
  history.forEach((h, i) => { const k = key(h); if (k) m.set(k, i); });
  return m;
}

const leastRecent = <T extends { id: string }>(items: T[], used: Map<string, number>) =>
  [...items]
    .map(x => ({ x, score: used.get(x.id) ?? -1, r: Math.random() }))
    .sort((a, b) => a.score - b.score || a.r - b.r)[0].x;

/** Category from the weekly calendar (CATEGORY env overrides), format = least recently used. */
export function planContent(history: HistoryEntry[], now = new Date()): Plan {
  const forced = process.env.CATEGORY?.trim();
  const valid = (id?: string) => Boolean(id && CATEGORIES.some(c => c.id === id));
  const ids = valid(forced) ? [forced!] : valid(FOCUS_CATEGORY) ? [FOCUS_CATEGORY] : WEEKDAY_CATEGORIES[localDay(now)];
  const category = leastRecent(ids.map(pickById), lastUsedIndex(history, h => h.pillar));
  let keywords: string[] | undefined;
  if (category.keywordClusters?.length) {
    const n = history.filter(h => h.keywords?.length).length; // rotate clusters across keyword posts
    const cluster = category.keywordClusters[n % category.keywordClusters.length];
    const k = Math.floor(Math.random() * cluster.length);
    keywords = [cluster[k], ...cluster.filter((_, i) => i !== k)].slice(0, 3);
  }
  const lastFormat = history.at(-1)?.format;
  const format = leastRecent(FORMATS.filter(f => f.id !== lastFormat), lastUsedIndex(history, h => h.format));
  return { category, format, keywords };
}

const SYSTEM = `You are the social media content lead for ${config.brandName} (${config.siteUrl}), a site with free AI tools for creators: Instagram, TikTok and YouTube tag generators, AI video ideas, AI YouTube descriptions, AI SEO titles, trending video ideas, plus SEO resources and blog content.
You write Facebook Page content.
${BRAND_RULES}
Output ONLY a JSON object, no markdown fences.`;

function userPrompt(plan: Plan, type: PostType, history: HistoryEntry[], date: string, notes?: string): string {
  const { category: c, format: f } = plan;
  const cutoff = new Date(Date.parse(date) - 30 * 86400_000).toISOString().slice(0, 10);
  const recent = history.filter(h => h.date >= cutoff)
    .map(h => `- [${h.pillar}${h.format ? '/' + h.format : ''}] ${h.headline} — ${h.topic}`).join('\n') || '(none)';

  const typeGuide = type === 'reel'
    ? `This is a 20-second vertical REEL (on-screen text scenes, no voice-over): hook scene, then one scene per bullet with its detail line, then a CTA end card. "headline" is the scroll-stopping HOOK shown first: name the viewer's problem or promise one specific payoff. Each bullet is one self-contained on-screen point. Keep the whole reel focused on ONE useful idea. Caption is shorter: 50-110 words.`
    : `This is an IMAGE post (one branded card). Caption: 70-150 words.`;

  return `Today: ${date}. Platform: Facebook Page.
${typeGuide}

CATEGORY: ${c.name}
Goal: ${c.goal}
Audience: ${c.audience}
Content ideas to choose from (pick one, or a specific angle of one; make it concrete, e.g. name the niche):
${c.ideas.map(i => `- ${i}`).join('\n')}
${c.rules?.length ? `Category rules:\n${c.rules.map(r => `- ${r}`).join('\n')}\n` : ''}${plan.keywords?.length ? `TARGET SEARCH KEYWORDS (real rising Google searches): "${plan.keywords.join('", "')}". Use the first one naturally (exact wording) in pinTitle and in pinDescription, and use one of them once in the caption or subline. No keyword stuffing.\n` : ''}
FORMAT: ${f.name}: ${f.how}
${notes ? `\nRESEARCH NOTES (from web search today; the only allowed source for anything called "trending"):\n${notes}\n` : c.research ? '\nNo research available today: write an evergreen idea and do not call anything trending.\n' : ''}
Already published in the last 30 days (do NOT reuse these topics, hooks or angles):
${recent}

Caption rules: first sentence is an attention-grabbing hook; explain the value; practical and specific; a few line breaks and at most 3 emojis; mention ${config.brandName} at most once; end with this CTA (wording may be lightly adapted): "${c.cta}". No URLs or hashtags inside the caption.

Return JSON with exactly these keys:
{
  "idea": "which content idea you chose",
  "topic": "one-line internal summary of the specific angle",
  "headline": "max 48 characters",
  "subline": "max 90 characters, supports the headline",
  "bullets": ["exactly 3 items, each max 48 characters"],
  "details": ["exactly 3 items, each max 85 characters: one concrete supporting sentence for the matching bullet"],
  "caption": "the Facebook caption",
  "hashtags": ["3-7 highly relevant hashtags without #, no unrelated trending tags"],
  "pinTitle": "Pinterest Pin title, max 90 characters, search-friendly (what people would type into Pinterest search), not identical to headline",
  "igCaption": "Instagram caption, 60-130 words, different wording from the Facebook caption: punchy first line, short lines with line breaks, max 4 emojis, ends with the CTA rewritten as 'Free tool — link in bio (RapidTagsAI.com)'; no URL, no hashtags",
  "pinDescription": "Pinterest description, 200-450 characters: different wording from the Facebook caption, natural keywords, what the reader will learn, ends with the CTA; no URL, no emojis, at most 3 hashtags at the end",
  "imagePrompt": "clean modern background illustration for this topic, NO text, NO logos"
}`;
}

function extractJson(text: string): any {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('No JSON object in model output');
  return JSON.parse(text.slice(start, end + 1));
}

const clamp = (s: unknown, n: number) => {
  const t = String(s ?? '').trim();
  return t.length <= n ? t : t.slice(0, n - 1).trimEnd() + '…';
};

const BANNED = /\b(guarantee[ds]?|go(?:es)? viral (?:overnight|instantly)|100% (?:rank|growth))\b/i;

function validate(raw: any, plan: Plan, sources?: Source[]): Post {
  const unnumber = (x: unknown) => String(x ?? '').replace(/^\s*(?:\d+[.):]\s+|\d+\s+-\s+|[-•*✅]\s+|(?:step|tip)\s*\d+\s*[:.-]\s*)/i, '');
  const bullets = Array.isArray(raw.bullets) ? raw.bullets.slice(0, 3).map((b: unknown) => clamp(unnumber(b), 52)) : [];
  const hashtags: string[] = (Array.isArray(raw.hashtags) ? raw.hashtags : [])
    .map((h: unknown) => String(h).replace(/^#/, '').replace(/[^\p{L}\p{N}_]/gu, ''))
    .filter(Boolean)
    .filter((h: string) => h.toLowerCase() !== 'rapidtagsai');

  const post: Post = {
    pillar: plan.category.id,
    format: plan.format.id,
    idea: clamp(raw.idea, 140),
    topic: clamp(raw.topic, 160),
    headline: clamp(raw.headline, 56),
    subline: clamp(raw.subline, 100),
    bullets,
    details: Array.isArray(raw.details) ? raw.details.slice(0, 3).map((d: unknown) => clamp(d, 95)) : [],
    cta: plan.category.cta,
    caption: String(raw.caption ?? '').replace(/https?:\/\/\S+/g, '').replace(/(^|\s)#[\p{L}\p{N}_]+/gu, '$1').trim(),
    hashtags: ['RapidTagsAI', ...new Set(hashtags)].slice(0, 8),
    pinTitle: clamp(raw.pinTitle || raw.headline, 100),
    igCaption: String(raw.igCaption || raw.caption || '').replace(/https?:\/\/\S+/g, '').replace(/(^|\s)#[\p{L}\p{N}_]+/gu, '$1').trim(),
    link: plan.category.url ?? config.siteUrl,
    keywords: plan.keywords ?? [],
    pinDescription: clamp(String(raw.pinDescription || raw.subline || '').replace(/https?:\/\/\S+/g, '').trim(), 500),
    imagePrompt: String(raw.imagePrompt ?? ''),
    ...(sources?.length ? { sources: sources.slice(0, 5) } : {}),
  };
  if (!post.headline || !post.caption || post.bullets.length < 3) throw new Error('Model output missing required fields');
  if (BANNED.test(post.caption) && !/no(t| one can)? guarantee/i.test(post.caption)) {
    throw new Error('Caption makes a guarantee claim; regenerating');
  }
  return post;
}

export async function generatePost(plan: Plan, type: PostType, history: HistoryEntry[], date: string): Promise<Post> {
  if (config.mockLlm) return validate(MOCK, plan);

  let notes: string | undefined;
  let sources: Source[] | undefined;
  if (plan.category.research) {
    const month = new Date(date).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const r = await research(
      `Today is ${date}. Find 3-5 video formats or topics that are currently trending (within roughly the last 30 days, ${month}) ` +
      `on YouTube Shorts, TikTok or Instagram Reels, preferably in technology, AI, gaming, education or entertainment, ` +
      `or upcoming seasonal content opportunities. For each give: name, one-line description, the date/timeframe it was reported, and the source. ` +
      `Only include items supported by the search results. Clearly separate verified trends from evergreen ideas.`);
    if (r) { notes = r.notes.slice(0, 4000); sources = r.sources; console.log(`Research: ${sources.length} sources`); }
    else console.warn('No research available; writing evergreen content');
  }

  let lastErr: unknown;
  for (let attempt = 1; attempt <= 5; attempt++) {
    if (attempt > 1) await new Promise(r => setTimeout(r, Math.min(60, 10 * 2 ** (attempt - 2)) * 1000)); // 10s, 20s, 40s, 60s
    try {
      return validate(extractJson(await complete(SYSTEM, userPrompt(plan, type, history, date, notes))), plan, sources);
    } catch (e) {
      lastErr = e;
      console.warn(`Generation attempt ${attempt} failed: ${(e as Error).message}`);
    }
  }
  throw lastErr;
}

/** Final Facebook message: caption + tracked link + hashtags. */
export function trackedUrl(post: Post, date: string, type: PostType, source: 'facebook' | 'pinterest' | 'instagram', medium = 'social'): string {
  const url = new URL(post.link || config.siteUrl);
  url.searchParams.set('utm_source', source);
  url.searchParams.set('utm_medium', medium);
  url.searchParams.set('utm_campaign', `autopost_${post.pillar}`);
  url.searchParams.set('utm_content', `${type}_${post.format}_${date}`);
  return url.toString();
}

export function buildIgCaption(post: Post): string {
  return `${post.igCaption}\n\n${post.hashtags.map(h => '#' + h).join(' ')}`.slice(0, 2200);
}

export function buildMessage(post: Post, date: string, type: PostType = 'photo'): string {
  const url = new URL(post.link || config.siteUrl);
  url.searchParams.set('utm_source', 'facebook');
  url.searchParams.set('utm_medium', 'social');
  url.searchParams.set('utm_campaign', `autopost_${post.pillar}`);
  url.searchParams.set('utm_content', `${type}_${post.format}_${date}`);
  return `${post.caption}\n\n🔗 ${url.toString()}\n\n${post.hashtags.map(h => '#' + h).join(' ')}`;
}

const MOCK = {
  idea: 'Instagram hashtag mistakes that reduce reach',
  topic: 'Why 3-5 niche hashtags beat 30 generic ones on Instagram Reels',
  headline: 'Stop Using 30 Hashtags',
  subline: 'Fewer, more specific hashtags help Instagram understand who your Reel is for.',
  bullets: ['Pick 3-5 tags that describe the Reel', 'Mix one broad tag with niche ones', 'Skip spammy tags like #followforfollow'],
  details: ['Describe the topic of this Reel, not your mood or the day.', 'One wide tag for reach, two to four niche tags for the right viewers.', 'Engagement-bait tags attract the wrong audience and add no context.'],
  caption: "Still pasting 30 hashtags under every Reel? 🤔\n\nInstagram uses hashtags mainly to understand what your content is about. A short list of specific, relevant tags gives a clearer signal than a wall of generic ones.\n\n✅ Describe the topic, not your mood\n✅ Combine 1 broad tag with 2-4 niche tags\n✅ Rotate sets per post instead of copy-pasting\n\nHow many hashtags do you use right now?\n\nTry the free tools at RapidTagsAI.com.",
  hashtags: ['InstagramTips', 'ReelsTips', 'HashtagStrategy', 'ContentCreator'],
  pinTitle: 'Instagram Hashtag Strategy: How Many Hashtags to Use on Reels',
  igCaption: 'Still pasting 30 hashtags? 🤔\n\nFewer, specific tags tell Instagram who your Reel is for.\n\n✅ 1 broad tag\n✅ 2-4 niche tags\n✅ Rotate sets\n\nFree tool — link in bio (RapidTagsAI.com)',
  pinDescription: 'Learn why a short set of specific hashtags works better than 30 generic ones on Instagram Reels. Use one broad tag plus a few niche tags that describe your content, and skip engagement-bait tags. Try the free tools at RapidTagsAI.com. #InstagramTips #HashtagStrategy',
  imagePrompt: 'Minimal 3D illustration of a smartphone with floating hashtag symbols, purple and blue gradient, soft lighting',
};

/** First comment with the website link (Facebook / Instagram). */
export function linkComment(url: string, source: 'facebook' | 'instagram'): string {
  return source === 'instagram'
    ? `🔗 Free tool: ${url.replace(/^https?:\/\//, '').split('?')[0]}\n(Tap the link in our bio to open it)`
    : `🔗 Try it free: ${url}`;
}
