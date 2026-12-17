// deno-lint-ignore-file no-explicit-any

// Simulated karaoke: Line-synced lyrics only know when each line starts and
// ends. To sing them word by word, every line is split into words and the
// line's time is shared out between them by how many letters each one has, so
// the light moves through the line at an even pace per letter. The result is a
// Syllable payload, and the Syllable renderer draws it like any other.
//
// The timings are an estimate, not the song's real word timing. The source
// payload is never changed: it is cached and reused, and turning the feature
// off has to bring back the plain Line rendering.

import { SplitLetters } from "./Applyer/Utils/SplitLetters.ts";
import { StripZeroWidth } from "./Applyer/Utils/StripZeroWidth.ts";

type SimSyllable = {
  Text: string;
  TransliteratedText?: string;
  StartTime: number;
  EndTime: number;
  IsPartOfWord: boolean;
  TransliteratedIsPartOfWord?: boolean;
  // The kana reading shown above this syllable's kanji.
  Furigana?: string;
};

type Word = { Text: string; IsPartOfWord: boolean };

const wordSegmenter =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter(undefined, { granularity: "word" })
    : null;

const WhitespaceRegex = /^\s+$/;

// Splits a line into the words it shows. Scripts written without spaces (Thai,
// Japanese, Chinese) are cut at word boundaries, and those words are joined
// (IsPartOfWord) so no gap is drawn between them. Punctuation stays on the
// word before it, or on the first word when it opens the line.
export function SplitWords(text: string): Word[] {
  const words: Word[] = [];
  let leading = "";
  let gapBefore = false;

  const segments = wordSegmenter
    ? Array.from(wordSegmenter.segment(text), (s) => ({ text: s.segment, wordLike: !!s.isWordLike }))
    : text.split(/(\s+)/).map((t) => ({ text: t, wordLike: !WhitespaceRegex.test(t) }));

  for (const segment of segments) {
    if (segment.text === "") continue;

    if (WhitespaceRegex.test(segment.text)) {
      gapBefore = true;
      continue;
    }

    const last = words[words.length - 1];
    if (!segment.wordLike && last && !gapBefore) {
      // Punctuation right after a word: "word," or "well-".
      last.Text += segment.text;
      continue;
    }
    if (!segment.wordLike && !last) {
      // Punctuation opening the line: ("word or ¿word.
      leading += segment.text;
      continue;
    }

    if (last) last.IsPartOfWord = !gapBefore;
    words.push({ Text: leading + segment.text, IsPartOfWord: false });
    leading = "";
    gapBefore = false;
  }

  if (leading) {
    if (words.length > 0) words[words.length - 1].Text += leading;
    else words.push({ Text: leading, IsPartOfWord: false });
  }

  return words;
}

const letterWeight = (text: string): number =>
  Math.max(1, SplitLetters(StripZeroWidth(text).replace(/\s+/g, "")).length);

// Lines the romanization to the words. With as many romanized words as words,
// they pair up one to one. Otherwise each romanized word goes to the word at the
// same share of the line, and words left without one are merged into the next
// word that has one, so every word that is drawn has both of its texts.
function groupWithRomanization(
  words: Word[],
  romanized: string
): { Text: string; TransliteratedText: string; IsPartOfWord: boolean }[] {
  const romanWords = romanized.split(/\s+/).filter((w) => w !== "");
  if (romanWords.length === 0) {
    return [
      {
        Text: words.map((w, i) => w.Text + (w.IsPartOfWord || i === words.length - 1 ? "" : " ")).join(""),
        TransliteratedText: romanized,
        IsPartOfWord: false,
      },
    ];
  }

  if (romanWords.length === words.length) {
    return words.map((w, i) => ({ ...w, TransliteratedText: romanWords[i] }));
  }

  const totalLetters = words.reduce((sum, w) => sum + letterWeight(w.Text), 0);
  const ends: number[] = [];
  let acc = 0;
  for (const w of words) {
    acc += letterWeight(w.Text);
    ends.push(acc);
  }

  const romanTotal = romanWords.reduce((sum, w) => sum + letterWeight(w), 0);
  const romanFor: string[][] = words.map(() => []);
  let romanAcc = 0;
  let wordIndex = 0;
  for (const romanWord of romanWords) {
    const weight = letterWeight(romanWord);
    const middle = ((romanAcc + weight / 2) / romanTotal) * totalLetters;
    romanAcc += weight;
    while (wordIndex < words.length - 1 && ends[wordIndex] < middle) wordIndex++;
    romanFor[wordIndex].push(romanWord);
  }

  const groups: { Text: string; TransliteratedText: string; IsPartOfWord: boolean }[] = [];
  let pending = "";
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const text = pending + w.Text;
    if (romanFor[i].length === 0 && i < words.length - 1) {
      pending = text + (w.IsPartOfWord ? "" : " ");
      continue;
    }
    pending = "";
    const roman = romanFor[i].join(" ");
    if (roman === "" && groups.length > 0) {
      // The last words got no romanization: they join the group before them.
      const previous = groups[groups.length - 1];
      previous.Text += (previous.IsPartOfWord ? "" : " ") + text;
      previous.IsPartOfWord = w.IsPartOfWord;
      continue;
    }
    groups.push({ Text: text, TransliteratedText: roman, IsPartOfWord: w.IsPartOfWord });
  }
  return groups;
}

// ── Readings in brackets ─────────────────────────────────────────────────────
//
// Japanese lyrics often write a kanji word's reading in brackets right after
// it: 彩る（いろどる）, 想（そう）. Those readings are taken out of the text and
// shown above the kanji they read instead.

export type FuriganaSpan = { start: number; end: number; reading: string };

/** A line's words as the Japanese dictionary reads them, or null when it can't yet. */
export type ReadWords = (text: string) => { start: number; surface: string; reading: string }[] | null;

const BracketedKana = /[(（]([ぁ-ゖァ-ヺー]+)[)）]/g;
const KanjiChar = /[\p{Script=Han}々〆ヶ]/u;
const HiraganaChar = /[ぁ-ゖ]/;
const MaxKanjiRuns = 3;

const toHiragana = (text: string): string =>
  text.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The words that can end right before a bracket, shortest first: a run of
// kanji with the kana after it (彩る), then that with the kanji and kana
// before it (取り出す). Each is a list of runs, kanji and kana alternating.
function baseCandidates(before: string): string[][] {
  const runs: string[] = [];
  let i = before.length;
  while (i > 0) {
    const kanji = KanjiChar.test(before[i - 1]);
    if (!kanji && !HiraganaChar.test(before[i - 1])) break;
    let j = i;
    while (j > 0 && (kanji ? KanjiChar.test(before[j - 1]) : HiraganaChar.test(before[j - 1]))) j--;
    runs.unshift(before.slice(j, i));
    i = j;
  }
  const candidates: string[][] = [];
  let kanjiRuns = 0;
  for (let k = runs.length - 1; k >= 0 && kanjiRuns < MaxKanjiRuns; k--) {
    if (!KanjiChar.test(runs[k][0])) continue;
    kanjiRuns++;
    candidates.push(runs.slice(k));
  }
  return candidates;
}

// Each kanji run's share of the reading, the kana runs matching themselves
// (取り出す, とりだす → と, だ), or null when the reading doesn't fit the word.
function alignReading(runs: string[], reading: string): string[] | null {
  const pattern = new RegExp(
    `^${runs.map((run) => (KanjiChar.test(run[0]) ? "(.+?)" : escapeRegExp(run))).join("")}$`
  );
  const match = toHiragana(reading).match(pattern);
  return match ? match.slice(1) : null;
}

// The dictionary's reading of text[from..to), when its words start and end there.
function dictionaryReading(words: ReturnType<ReadWords>, from: number, to: number): string | null {
  if (!words) return null;
  const inside = words.filter((w) => w.start >= from && w.start + w.surface.length <= to);
  const covered = inside.reduce((sum, w) => sum + w.surface.length, 0);
  if (covered !== to - from || inside.some((w) => w.reading === "")) return null;
  return toHiragana(inside.map((w) => w.reading).join(""));
}

/**
 * The text without the bracketed readings, and where each reading goes in it.
 * Of the words that can end before a bracket, the one the dictionary reads the
 * same way is used (肌掠めた（かすめた）reads 掠, not 肌掠); failing that, the
 * longest whose kana the reading also has (喜怒哀楽を彩る（いろどる）reads 彩,
 * not 喜怒哀楽). Brackets that read nothing before them (kana only, or after a
 * space) stay.
 */
export function ExtractFurigana(text: string, readWords?: ReadWords): { text: string; furigana: FuriganaSpan[] } {
  const furigana: FuriganaSpan[] = [];
  let words: ReturnType<ReadWords> = null;
  let wordsRead = false;
  let out = "";
  let last = 0;
  for (const match of text.matchAll(BracketedKana)) {
    const open = match.index ?? 0;
    const before = text.slice(last, open);
    let aligned: { runs: string[]; readings: string[] } | null = null;

    const candidates = baseCandidates(before);
    if (readWords && candidates.length > 0) {
      if (!wordsRead) {
        words = readWords(text);
        wordsRead = true;
      }
      // Also the words that start inside the first kanji run (掠めた in 肌掠めた).
      const extended: string[][] = [];
      for (const runs of candidates) {
        extended.push(runs);
        for (let cut = 1; cut < runs[0].length; cut++) extended.push([runs[0].slice(cut), ...runs.slice(1)]);
      }
      const reading = toHiragana(match[1]);
      for (const runs of extended) {
        const length = runs.join("").length;
        if (dictionaryReading(words, open - length, open) !== reading) continue;
        const readings = alignReading(runs, match[1]);
        if (readings) {
          aligned = { runs, readings };
          break;
        }
      }
    }

    for (const runs of aligned ? [] : candidates.reverse()) {
      const readings = alignReading(runs, match[1]);
      if (readings) {
        aligned = { runs, readings };
        break;
      }
    }
    out += before;
    if (!aligned) {
      out += match[0];
    } else {
      let at = out.length - aligned.runs.join("").length;
      let k = 0;
      for (const run of aligned.runs) {
        if (KanjiChar.test(run[0])) furigana.push({ start: at, end: at + run.length, reading: aligned.readings[k++] });
        at += run.length;
      }
    }
    last = open + match[0].length;
  }
  if (furigana.length === 0) return { text, furigana };
  return { text: out + text.slice(last), furigana };
}

// The romanization of a reading taken out of the text, glued to the word it
// reads: "irodoru(irodoru)".
const RomanizedReading = /(?<=\S)[(（][a-zāēīōūâêîôû' -]+[)）]/giu;

// Splits the syllables that hold a reading's kanji, so each reading sits on
// exactly the kanji it reads. The pieces share the syllable's time by letters.
function attachFurigana(parts: SimSyllable[], text: string, furigana: FuriganaSpan[]): SimSyllable[] {
  const out: SimSyllable[] = [];
  let cursor = 0;
  for (const part of parts) {
    const at = text.indexOf(part.Text, cursor);
    if (at < 0) {
      out.push(part);
      continue;
    }
    cursor = at + part.Text.length;
    const spans = furigana.filter((f) => f.start >= at && f.end <= cursor);
    if (spans.length === 0) {
      out.push(part);
      continue;
    }

    const cuts = [...new Set([0, ...spans.flatMap((f) => [f.start - at, f.end - at]), part.Text.length])].sort(
      (a, b) => a - b
    );
    const pieces = cuts.slice(0, -1).map((cut, i) => part.Text.slice(cut, cuts[i + 1]));
    const weights = pieces.map(letterWeight);
    const total = weights.reduce((sum, w) => sum + w, 0) || 1;
    const duration = part.EndTime - part.StartTime;
    let elapsed = 0;
    pieces.forEach((piece, i) => {
      const last = i === pieces.length - 1;
      const pieceStart = part.StartTime + (duration * elapsed) / total;
      elapsed += weights[i];
      const span = spans.find((f) => f.start - at === cuts[i] && f.end - at === cuts[i + 1]);
      out.push({
        ...part,
        Text: piece,
        StartTime: pieceStart,
        EndTime: last ? part.EndTime : part.StartTime + (duration * elapsed) / total,
        IsPartOfWord: last ? part.IsPartOfWord : true,
        // The word's romanization stays whole, on its first piece.
        ...(part.TransliteratedText !== undefined
          ? {
              TransliteratedText: i === 0 ? part.TransliteratedText : "",
              TransliteratedIsPartOfWord: last ? part.TransliteratedIsPartOfWord : true,
            }
          : {}),
        ...(span ? { Furigana: span.reading } : {}),
      });
    });
  }
  return out;
}

// One Line-synced line as timed syllables.
export function SimulateLineSyllables(line: any, readWords?: ReadWords): SimSyllable[] {
  const start = Number(line?.StartTime) || 0;
  const end = Number(line?.EndTime) || start;
  const extracted = ExtractFurigana(typeof line?.Text === "string" ? line.Text : "", readWords);
  const text = extracted.text;
  const sourceRomanized: string | undefined =
    typeof line?.TransliteratedText === "string" ? line.TransliteratedText : undefined;
  const romanized =
    sourceRomanized !== undefined && extracted.furigana.length > 0
      ? sourceRomanized.replace(RomanizedReading, "")
      : sourceRomanized;

  const words = SplitWords(text);
  if (words.length === 0 || end <= start) {
    return [
      {
        Text: text,
        ...(romanized !== undefined ? { TransliteratedText: romanized } : {}),
        StartTime: start,
        EndTime: Math.max(start, end),
        IsPartOfWord: false,
      },
    ];
  }

  const parts =
    romanized !== undefined
      ? groupWithRomanization(words, romanized).map((g) => ({ ...g, TransliteratedIsPartOfWord: false }))
      : words;

  const weights = parts.map((p) => letterWeight(p.Text));
  const total = weights.reduce((sum, w) => sum + w, 0);
  const duration = end - start;

  let elapsed = 0;
  const timed: SimSyllable[] = parts.map((part, i) => {
    const syllableStart = start + (duration * elapsed) / total;
    elapsed += weights[i];
    const syllableEnd = i === parts.length - 1 ? end : start + (duration * elapsed) / total;
    return { ...part, StartTime: syllableStart, EndTime: syllableEnd };
  });
  return attachFurigana(timed, text, extracted.furigana);
}

// A Line payload as a Syllable payload with estimated word timing.
export function SimulateKaraoke(lyrics: any, readWords?: ReadWords): any {
  const content = Array.isArray(lyrics?.Content) ? lyrics.Content : [];
  return {
    ...lyrics,
    Type: "Syllable",
    SimulatedKaraoke: true,
    Content: content
      .filter((line: any) => line?.Type === undefined || line.Type === "Vocal")
      .map((line: any) => {
        const syllables = SimulateLineSyllables(line, readWords);
        return {
          Type: "Vocal",
          ...(line.OppositeAligned ? { OppositeAligned: true } : {}),
          Lead: {
            StartTime: line.StartTime,
            EndTime: line.EndTime,
            Syllables: syllables,
          },
        };
      }),
  };
}
