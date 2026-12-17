// deno-lint-ignore-file no-explicit-any

// More lyrics sources, asked when Spicy Lyrics has no timed lyrics for a song
// (none at all, or Static lyrics only). Each is sent the song's title, artist
// and length, nothing else. They are asked together, and the first in this
// order with timed lyrics wins, word-timed before line-timed:
//
//   AMLL TTML DB (word-timed TTML) → NetEase → QQ Music → LRCLIB
//
// NetEase and QQ Music don't allow requests from a web page (CORS), so they go
// through Spicetify's CosmosAsync, which sends them from the client.

import { ParseTTML } from "../manager/parseTTML.ts";
import {
  type Candidate,
  HasTimedLyric,
  IsSameSong,
  LrcToLineLyrics,
  type TrackInfo,
  YrcToSyllableLyrics,
} from "./parse.ts";
import Logger from "../../Logger.ts";

const logger = new Logger("Fallback Lyrics");

const SOURCE_TIMEOUT_MS = 7000;

export type FallbackHit = {
  lyrics: any;
  /** Shown as "Provided by"; see ProviderMap. */
  source: "ttml-db" | "ncm" | "qqm" | "lrclib";
};

// ── Transport ─────────────────────────────────────────────────────────────────

const withTimeout = <T>(work: Promise<T>, ms = SOURCE_TIMEOUT_MS): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });

async function getJson(url: string): Promise<any> {
  const res = await withTimeout(fetch(url, { headers: { Accept: "application/json" } }));
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const parseMaybeJson = (value: any): any => {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

const cosmosGet = async (url: string, headers: Record<string, string>): Promise<any> =>
  parseMaybeJson(await withTimeout(Spicetify.CosmosAsync.get(url, undefined, headers)));

const cosmosPost = async (url: string, body: any, headers: Record<string, string>): Promise<any> =>
  parseMaybeJson(await withTimeout(Spicetify.CosmosAsync.post(url, body, headers)));

const query = (params: Record<string, string | number>): string =>
  Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");

const decodeBase64Utf8 = (text: string): string => {
  const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
};

// ── AMLL TTML DB ──────────────────────────────────────────────────────────────

async function fromAmll(track: TrackInfo): Promise<FallbackHit | null> {
  const base = "https://api.amll.dev/v1/lyrics";
  for (const artist of track.artists.slice(0, 2)) {
    const search = await getJson(`${base}/search?${query({ trackName: track.title, artistName: artist })}`);
    const items: any[] = search?.data?.items ?? [];
    // AMLL lists no lengths, so the artist has to match.
    const item = items.find((it) =>
      (it.musicNames ?? []).some((name: string) =>
        IsSameSong({ ...track, durationSec: 0 }, { title: name, artists: it.artistNames ?? [], durationSec: 0 })
      )
    );
    if (!item?.id) continue;
    const got = await getJson(`${base}/get?${query({ id: item.id })}`);
    const data = got?.data ?? got;
    const ttml = ["lyrics", "ttml", "content"]
      .map((key) => data?.[key])
      .find((value) => typeof value === "string" && /<tt[\s>]/i.test(value));
    const lyrics = ttml ? ParseTTML(ttml) : null;
    if (lyrics && lyrics.Type !== "Static") return { lyrics, source: "ttml-db" };
  }
  return null;
}

// ── NetEase Cloud Music ───────────────────────────────────────────────────────

const NeteaseHeaders = { Referer: "https://music.163.com" };

async function fromNetease(track: TrackInfo): Promise<FallbackHit | null> {
  const searches = [`${track.artists[0] ?? ""} ${track.title}`.trim(), track.title];
  const seen = new Set<string>();
  const matches: string[] = [];

  for (const s of searches) {
    const res = await cosmosGet(
      `https://music.163.com/api/cloudsearch/pc?${query({ s, type: 1, offset: 0, limit: 8 })}`,
      NeteaseHeaders
    );
    for (const song of res?.result?.songs ?? []) {
      const id = String(song.id);
      if (seen.has(id)) continue;
      seen.add(id);
      const candidate: Candidate = {
        title: song.name ?? "",
        artists: (song.ar ?? song.artists ?? []).map((a: any) => a.name ?? ""),
        durationSec: (song.dt ?? song.duration ?? 0) / 1000,
      };
      if (IsSameSong(track, candidate)) matches.push(id);
    }
    if (matches.length > 0) break;
  }

  // Word timing belongs to a release, so the first word-timed copy of up to
  // three matches wins, else the first with timed lines.
  const answers = await Promise.all(
    matches.slice(0, 3).map((id) =>
      cosmosGet(
        `https://music.163.com/api/song/lyric?${query({ os: "pc", id, lv: -1, kv: -1, tv: -1, yv: -1, rv: -1 })}`,
        NeteaseHeaders
      ).catch(() => null)
    )
  );

  for (const answer of answers) {
    const yrc = answer?.yrc?.lyric;
    const lyrics = typeof yrc === "string" && yrc.trim() ? YrcToSyllableLyrics(yrc) : null;
    if (lyrics) return { lyrics, source: "ncm" };
  }
  for (const answer of answers) {
    const lrc = answer?.lrc?.lyric;
    const lyrics = typeof lrc === "string" ? LrcToLineLyrics(lrc, track.durationSec, track.title) : null;
    if (lyrics) return { lyrics, source: "ncm" };
  }
  return null;
}

// ── QQ Music ──────────────────────────────────────────────────────────────────

const QqHeaders = { Referer: "https://y.qq.com/" };
const QqApi = "https://u.y.qq.com/cgi-bin/musicu.fcg";

type QqSong = Candidate & { mid: string };

const qqSong = (s: any): QqSong => ({
  title: s.name ?? "",
  artists: (s.singer ?? []).map((a: any) => a.name ?? ""),
  durationSec: s.interval ?? 0,
  mid: s.mid ?? "",
});

async function qqSearch(text: string): Promise<QqSong[]> {
  const res = await cosmosPost(
    QqApi,
    {
      req_1: {
        module: "music.search.SearchCgiService",
        method: "DoSearchForQQMusicDesktop",
        param: { num_per_page: 8, page_num: 1, query: text, search_type: 0 },
      },
    },
    QqHeaders
  );
  const list = res?.req_1?.code === 0 ? res?.req_1?.data?.body?.song?.list : null;
  if (Array.isArray(list)) return list.map(qqSong);

  // The search throttles an address for a while (code 2001). The search box's
  // suggestions still answer then, with lengths from a track details request.
  const suggest = await cosmosGet(
    `https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?${query({ key: text, format: "json" })}`,
    QqHeaders
  );
  const mids: string[] = (suggest?.data?.song?.itemlist ?? []).map((it: any) => it.mid).filter(Boolean);
  if (mids.length === 0) return [];
  const details = await cosmosPost(
    QqApi,
    {
      comm: { ct: "19", cv: "1859", uin: "0" },
      req_1: {
        module: "music.trackInfo.UniformRuleCtrl",
        method: "CgiGetTrackInfo",
        param: { types: mids.map(() => 0), mids },
      },
    },
    QqHeaders
  );
  return (details?.req_1?.data?.tracks ?? []).map(qqSong);
}

async function fromQq(track: TrackInfo): Promise<FallbackHit | null> {
  const songs = await qqSearch(`${track.artists[0] ?? ""} ${track.title}`.trim());
  for (const song of songs.filter((s) => s.mid && IsSameSong(track, s)).slice(0, 3)) {
    // The plain lyric endpoint refuses requests from here (-1310); this one
    // answers with the LRC in base64.
    const res = await cosmosPost(
      QqApi,
      {
        comm: { ct: "19", cv: "1873", uin: "0" },
        req: {
          module: "music.musichallSong.PlayLyricInfo",
          method: "GetPlayLyricInfo",
          param: { songMID: song.mid, qrc: 0, trans: 0, roma: 0, crypt: 0 },
        },
      },
      QqHeaders
    );
    let text: string = typeof res?.req?.data?.lyric === "string" ? res.req.data.lyric : "";
    if (text && !text.trim().startsWith("[")) {
      try {
        text = decodeBase64Utf8(text);
      } catch {
        continue;
      }
    }
    const lyrics = text ? LrcToLineLyrics(text, track.durationSec, track.title) : null;
    if (lyrics) return { lyrics, source: "qqm" };
  }
  return null;
}

// ── LRCLIB ────────────────────────────────────────────────────────────────────

async function fromLrclib(track: TrackInfo): Promise<FallbackHit | null> {
  const searches = [
    query({ track_name: track.title, artist_name: track.artists[0] ?? "" }),
    query({ q: track.title }),
  ];
  for (const s of searches) {
    const results: any[] = (await getJson(`https://lrclib.net/api/search?${s}`)) ?? [];
    for (const r of results) {
      if (typeof r?.syncedLyrics !== "string" || !HasTimedLyric(r.syncedLyrics)) continue;
      const candidate: Candidate = {
        title: r.trackName ?? r.name ?? "",
        artists: String(r.artistName ?? "").split(/\s*(?:,|&|、|\bfeat\.?|\bft\.?)\s*/i),
        durationSec: r.duration ?? 0,
      };
      if (!IsSameSong(track, candidate)) continue;
      const lyrics = LrcToLineLyrics(r.syncedLyrics, track.durationSec, track.title);
      if (lyrics) return { lyrics, source: "lrclib" };
    }
  }
  return null;
}

// ── Picking ───────────────────────────────────────────────────────────────────

const SOURCES: { name: string; run: (track: TrackInfo) => Promise<FallbackHit | null> }[] = [
  { name: "AMLL TTML DB", run: fromAmll },
  { name: "NetEase", run: fromNetease },
  { name: "QQ Music", run: fromQq },
  { name: "LRCLIB", run: fromLrclib },
];

// `only` limits the lookup to one source by name, for testing.
export async function FindFallbackLyrics(track: TrackInfo, only?: string): Promise<FallbackHit | null> {
  const sources = only ? SOURCES.filter((s) => s.name === only) : SOURCES;
  const settled = await Promise.allSettled(sources.map((s) => withTimeout(s.run(track), SOURCE_TIMEOUT_MS * 2)));
  const hits: FallbackHit[] = [];
  settled.forEach((result, i) => {
    if (result.status === "fulfilled") {
      if (result.value) hits.push(result.value);
    } else {
      logger.warn(`${sources[i].name} failed`, result.reason);
    }
  });
  return hits.find((h) => h.lyrics.Type === "Syllable") ?? hits[0] ?? null;
}

// ── Cache ─────────────────────────────────────────────────────────────────────

const CACHE_PREFIX = "SLFallback:v1:";
const HIT_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 24 * 60 * 60 * 1000;

type CacheEntry = { at: number; hit: FallbackHit | null };

export function ReadFallbackCache(uri: string): CacheEntry | undefined {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + uri);
    if (!raw) return undefined;
    const entry = JSON.parse(raw) as CacheEntry;
    const ttl = entry.hit ? HIT_TTL_MS : MISS_TTL_MS;
    if (Date.now() - entry.at > ttl) {
      localStorage.removeItem(CACHE_PREFIX + uri);
      return undefined;
    }
    return entry;
  } catch {
    return undefined;
  }
}

export function WriteFallbackCache(uri: string, hit: FallbackHit | null): void {
  try {
    localStorage.setItem(CACHE_PREFIX + uri, JSON.stringify({ at: Date.now(), hit } satisfies CacheEntry));
  } catch (error) {
    logger.warn("Could not cache fallback lyrics", error);
  }
}

// ── For other extensions ──────────────────────────────────────────────────────

/**
 * The extra sources' lyrics for a track, through the same cache the lyrics
 * page uses, so a song looked up by either is not looked up again. Exposed as
 * `window.SpicyLyrics.lyrics.moreSources` for extensions that show lyrics
 * elsewhere. Resolves to `{ lyrics, source }` (a Line or Syllable payload) or
 * null.
 */
export async function MoreSourcesFor(track: TrackInfo & { uri: string }): Promise<FallbackHit | null> {
  if (!track?.uri || typeof track.title !== "string" || !Array.isArray(track.artists)) return null;
  const cached = ReadFallbackCache(track.uri);
  if (cached) return cached.hit;
  const hit = await FindFallbackLyrics({
    title: track.title,
    artists: track.artists,
    durationSec: Number(track.durationSec) || 0,
  });
  WriteFallbackCache(track.uri, hit);
  return hit;
}
