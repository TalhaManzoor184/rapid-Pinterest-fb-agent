import { config, required } from './config.js';

/**
 * Instagram publishing through the Instagram account linked to the Facebook Page (Instagram Graph API).
 * Uses the same Page access token; it needs instagram_basic + instagram_content_publish
 * in addition to the Page permissions.
 *  - Image posts: Instagram fetches the image from a public JPEG URL, so the image is first uploaded to the
 *    Page as an unpublished photo (or the already-published Facebook photo is reused) and its CDN URL is passed.
 *  - Reels: uploaded directly with the resumable upload API (no public URL needed).
 */

const graph = (path: string) => `https://graph.facebook.com/${config.fbGraphVersion}/${path}`;
const token = () => required('FB_PAGE_ACCESS_TOKEN');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function parse(res: Response, what: string): Promise<any> {
  const text = await res.text();
  let json: any;
  try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 400) }; }
  if (!res.ok || json.error) {
    const e = json.error ?? {};
    const hint = e.code === 10 || e.code === 200 || /permission/i.test(e.message ?? '')
      ? (what === 'comment'
        ? ' — the Page token needs instagram_manage_comments (regenerate it with that permission)'
        : ' — the Page token needs instagram_basic and instagram_content_publish (regenerate it with those permissions)')
      : '';
    throw new Error(`Instagram ${what} ${res.status}: ${e.message ?? JSON.stringify(json)} (code ${e.code}, subcode ${e.error_subcode})${hint}`);
  }
  return json;
}

export interface IgAccount { id: string; username?: string }

/** Instagram professional account linked to the Page (IG_USER_ID overrides). */
export async function igAccount(): Promise<IgAccount | undefined> {
  const fixed = process.env.IG_USER_ID?.trim();
  if (fixed) return { id: fixed };
  const json = await parse(await fetch(
    `${graph(required('FB_PAGE_ID'))}?fields=instagram_business_account{id,username}&access_token=${encodeURIComponent(token())}`,
  ), 'linked account lookup');
  const a = json.instagram_business_account;
  return a?.id ? { id: String(a.id), username: a.username } : undefined;
}

/** Public JPEG URL of a Facebook photo (largest size). */
export async function fbPhotoUrl(photoId: string): Promise<string> {
  const json = await parse(await fetch(`${graph(photoId)}?fields=images&access_token=${encodeURIComponent(token())}`), 'photo url');
  const src = (json.images ?? []).sort((a: any, b: any) => b.width - a.width)[0]?.source;
  if (!src) throw new Error('Instagram: could not get a public URL for the image');
  return src;
}

/** Uploads an image to the Page without publishing it, only to get a public JPEG URL for Instagram. */
export async function unpublishedPhotoUrl(png: Buffer): Promise<string> {
  const form = new FormData();
  form.append('source', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'ig.png');
  form.append('published', 'false');
  form.append('temporary', 'true');
  form.append('access_token', token());
  const json = await parse(await fetch(graph(`${required('FB_PAGE_ID')}/photos`), { method: 'POST', body: form }), 'image staging');
  return fbPhotoUrl(json.id);
}

async function waitReady(containerId: string, minutes: number): Promise<void> {
  const deadline = Date.now() + minutes * 60_000;
  while (Date.now() < deadline) {
    const s = await parse(await fetch(`${graph(containerId)}?fields=status_code,status&access_token=${encodeURIComponent(token())}`), 'status');
    if (s.status_code === 'FINISHED') return;
    if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') throw new Error(`Instagram media ${s.status_code}: ${s.status ?? ''}`);
    await sleep(Number(process.env.IG_POLL_MS ?? 8_000));
  }
  throw new Error(`Instagram media still processing after ${minutes} min`);
}

async function publish(igId: string, containerId: string): Promise<{ id: string; url: string }> {
  const json = await parse(await fetch(graph(`${igId}/media_publish`), {
    method: 'POST', body: new URLSearchParams({ creation_id: containerId, access_token: token() }),
  }), 'publish');
  let url = `https://www.instagram.com/`;
  try {
    const m = await parse(await fetch(`${graph(json.id)}?fields=permalink&access_token=${encodeURIComponent(token())}`), 'permalink');
    if (m.permalink) url = m.permalink;
  } catch { /* permalink is optional */ }
  return { id: String(json.id), url };
}

export async function postImage(igId: string, imageUrl: string, caption: string) {
  const c = await parse(await fetch(graph(`${igId}/media`), {
    method: 'POST', body: new URLSearchParams({ image_url: imageUrl, caption, access_token: token() }),
  }), 'image container');
  await waitReady(c.id, 2);
  return publish(igId, c.id);
}

/** Reel from a public video URL (fallback when the direct upload fails). */
export async function postReelFromUrl(igId: string, videoUrl: string, caption: string) {
  const c = await parse(await fetch(graph(`${igId}/media`), {
    method: 'POST',
    body: new URLSearchParams({ media_type: 'REELS', video_url: videoUrl, caption, share_to_feed: 'true', thumb_offset: '2500', access_token: token() }),
  }), 'reel container (url)');
  await waitReady(c.id, 8);
  return publish(igId, c.id);
}

/** Comments on an Instagram post/reel. Needs instagram_manage_comments. */
export async function addComment(mediaId: string, message: string): Promise<string> {
  const json = await parse(await fetch(graph(`${mediaId}/comments`), {
    method: 'POST', body: new URLSearchParams({ message, access_token: token() }),
  }), 'comment');
  return json.id;
}

export async function postReel(igId: string, mp4: Buffer, caption: string) {
  const c = await parse(await fetch(graph(`${igId}/media`), {
    method: 'POST',
    body: new URLSearchParams({
      media_type: 'REELS', upload_type: 'resumable', caption, share_to_feed: 'true', thumb_offset: '2500', access_token: token(),
    }),
  }), 'reel container');
  const uploadUri: string = c.uri ?? `https://rupload.facebook.com/ig-api-upload/${config.fbGraphVersion}/${c.id}`;
  const up = await fetch(uploadUri, {
    method: 'POST',
    headers: { Authorization: `OAuth ${token()}`, offset: '0', file_size: String(mp4.length) },
    body: new Uint8Array(mp4),
  });
  if (!up.ok) throw new Error(`Instagram reel upload ${up.status}: ${(await up.text()).slice(0, 300)}`);
  await waitReady(c.id, 6);
  return publish(igId, c.id);
}
