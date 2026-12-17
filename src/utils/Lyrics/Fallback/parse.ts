// deno-lint-ignore-file no-explicit-any

// Turns what the extra lyrics sources answer with (LRC, NetEase's word-timed
// YRC) into the payloads the renderers take, and decides whether a search hit
// is the song that is playing. No network and no DOM here, so it can be tested
// on its own.

import { SplitLetters } from "../Applyer/Utils/SplitLetters.ts";

// ── Matching ──────────────────────────────────────────────────────────────────

export type TrackInfo = {
  title: string;
  artists: string[];
  /** Song length in seconds, 0 when unknown. */
  durationSec: number;
};

export type Candidate = {
  title: string;
  artists: string[];
  durationSec: number;
};

const fold = (text: string): string =>
  text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

// The title without what releases add to it: "(feat. X)", "[Remastered]",
// "- Live at ...", full-width brackets.
const titleCore = (title: string): string =>
  fold(
    title
      .normalize("NFKC")
      .replace(/[(\[{【「『（][^)\]}】」』）]*[)\]}】」』）]/g, " ")
      .replace(/\s+[-–—]\s+.*$/, " ")
  );

export function SameTitle(a: string, b: string): boolean {
  const coreA = titleCore(a);
  const coreB = titleCore(b);
  if (coreA !== "" && coreA === coreB) return true;
  return fold(a) !== "" && fold(a) === fold(b);
}

export function SameArtist(want: string[], got: string[]): boolean {
  const wanted = want.map(fold).filter((a) => a.length > 0);
  const found = got.map(fold).filter((a) => a.length > 0);
  return wanted.some((w) => found.some((f) => f === w || f.includes(w) || w.includes(f)));
}

// The same title is required. A matching artist allows a few seconds of
// difference in length (other pressings, trimmed silence); without one (an
// artist written in another script, a game or label credited instead) only a
// near-identical length is trusted.
export function IsSameSong(track: TrackInfo, candidate: Candidate): boolean {
  if (!SameTitle(track.title, candidate.title)) return false;
  const artist = SameArtist(track.artists, candidate.artists);
  if (!track.durationSec || !candidate.durationSec) return artist;
  const diff = Math.abs(track.durationSec - candidate.durationSec);
  return artist ? diff <= 4 : diff <= 1.5;
}

// ── Credits ───────────────────────────────────────────────────────────────────

// "作词 : X", "Composer：Y", "プロダクション : Z" at the top of a file.
const CreditRegex = /^[^:：]{1,24}\s*[:：]\s*\S/;
// Rights notices ("词版权管理方：…", "录音作品及MV版权：…").
const RightsRegex = /版权|著作权|©|\(c\)\s*\d{4}/i;
// The "pure music, please enjoy" note on instrumentals.
const InstrumentalRegex = /^(纯音乐，?请欣赏|此歌曲为没有填词的纯音乐，?请您欣赏)$/;

export const IsCredit = (text: string): boolean => CreditRegex.test(text.trim()) || RightsRegex.test(text);

export const IsInstrumentalNote = (text: string): boolean => InstrumentalRegex.test(text.trim());

// ── LRC ───────────────────────────────────────────────────────────────────────

const StampRegex = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const OffsetRegex = /^\[offset:\s*([+-]?\d+)\s*\]/im;

type Stamped = { t: number; text: string };

function readStamps(lrc: string): Stamped[] {
  const offsetMatch = lrc.match(OffsetRegex);
  // A positive offset means the lyrics come sooner.
  const offset = offsetMatch ? -Number(offsetMatch[1]) / 1000 : 0;
  const entries: Stamped[] = [];
  for (const raw of lrc.split(/\r?\n/)) {
    const stamps: number[] = [];
    let rest = raw;
    StampRegex.lastIndex = 0;
    let m: RegExpExecArray | null;
    let last = 0;
    while ((m = StampRegex.exec(raw)) !== null) {
      if (m.index !== last) break;
      const frac = m[3] ? Number(m[3]) / 10 ** m[3].length : 0;
      stamps.push(Number(m[1]) * 60 + Number(m[2]) + frac + offset);
      last = StampRegex.lastIndex;
    }
    if (stamps.length === 0) continue;
    rest = raw.slice(last).trim();
    for (const t of stamps) entries.push({ t: Math.max(0, t), text: rest });
  }
  return entries.sort((a, b) => a.t - b.t);
}

// How long a line plausibly lasts when the next one is far off: LRC only says
// when lines start, and an instrumental after a line would otherwise stretch
// it, and its word-by-word light, over the whole break.
const plausibleLength = (text: string): number =>
  Math.max(4, SplitLetters(text.replace(/\s+/g, "")).length * 0.6 + 2);

// "Title - Artist" as the first line of a file.
const isTitleLine = (text: string, title: string): boolean =>
  title !== "" && /\s[-–—]\s/.test(text) && fold(text).startsWith(fold(title));

// Line-timed LRC as a Line payload, or null when it holds no timed lyric.
// `title` lets a leading "Title - Artist" line be dropped.
export function LrcToLineLyrics(lrc: string, durationSec = 0, title = ""): any | null {
  const entries = readStamps(lrc);

  // Credits are only dropped from the top, before the first lyric, so a sung
  // line with a colon in it is kept.
  let first = 0;
  while (
    first < entries.length &&
    (entries[first].text === "" || IsCredit(entries[first].text) || isTitleLine(entries[first].text, title))
  ) {
    first++;
  }
  const kept = entries.slice(first).filter((e) => !RightsRegex.test(e.text));

  const content: any[] = [];
  for (let i = 0; i < kept.length; i++) {
    const { t, text } = kept[i];
    if (text === "" || IsInstrumentalNote(text)) continue;
    const next = kept[i + 1]?.t;
    const songEnd = durationSec > t ? durationSec : t + plausibleLength(text);
    const end = Math.min(next !== undefined && next > t ? next : songEnd, t + plausibleLength(text));
    content.push({ Type: "Vocal", Text: text, StartTime: t, EndTime: Math.max(end, t + 0.5) });
  }

  if (content.length === 0) return null;
  return { Type: "Line", StartTime: content[0].StartTime, Content: content };
}

// Whether an LRC has at least one timed lyric (not just credits at 00:00).
export const HasTimedLyric = (lrc: string): boolean => LrcToLineLyrics(lrc) !== null;

// ── YRC (NetEase word timing) ─────────────────────────────────────────────────

const YrcLineRegex = /^\[(\d+),(\d+)\](.*)$/;
const YrcWordRegex = /\((\d+),(\d+),[^)]*\)([^()]*)/g;

// `[lineStart,lineLength](wordStart,wordLength,0)word…`, all in ms. Word starts
// are absolute. Returns a Syllable payload, or null when nothing is timed.
export function YrcToSyllableLyrics(yrc: string): any | null {
  const content: any[] = [];
  for (const raw of yrc.split(/\r?\n/)) {
    const line = raw.trim().match(YrcLineRegex);
    if (!line) continue;
    const start = Number(line[1]);
    const length = Number(line[2]);

    const words: { at: number; len: number; text: string }[] = [];
    YrcWordRegex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = YrcWordRegex.exec(line[3])) !== null) {
      if (m[3] === "") continue;
      words.push({ at: Number(m[1]), len: Number(m[2]), text: m[3] });
    }
    if (words.length === 0) continue;

    const body = words.map((w) => w.text).join("").trim();
    if (body === "" || IsCredit(body) || IsInstrumentalNote(body)) continue;

    // Should a line come with its words timed from the line's start, add the start back.
    const base = words[0].at + 1000 < start ? start : 0;

    const syllables: any[] = [];
    for (const w of words) {
      const text = w.text.trim();
      if (text === "") {
        // A gap on its own: the word before ends there.
        if (syllables.length > 0) syllables[syllables.length - 1].IsPartOfWord = false;
        continue;
      }
      if (/^\s/.test(w.text) && syllables.length > 0) syllables[syllables.length - 1].IsPartOfWord = false;
      syllables.push({
        Text: text,
        StartTime: (base + w.at) / 1000,
        EndTime: (base + w.at + w.len) / 1000,
        IsPartOfWord: !/\s$/.test(w.text),
      });
    }
    if (syllables.length === 0) continue;
    syllables[syllables.length - 1].IsPartOfWord = false;

    content.push({
      Type: "Vocal",
      Lead: {
        StartTime: start / 1000,
        EndTime: Math.max((start + length) / 1000, syllables[syllables.length - 1].EndTime),
        Syllables: syllables,
      },
    });
  }

  if (content.length === 0) return null;
  return { Type: "Syllable", StartTime: content[0].Lead.StartTime, Content: content };
}
