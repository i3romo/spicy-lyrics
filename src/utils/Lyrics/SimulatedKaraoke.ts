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

// One Line-synced line as timed syllables.
export function SimulateLineSyllables(line: any): SimSyllable[] {
  const start = Number(line?.StartTime) || 0;
  const end = Number(line?.EndTime) || start;
  const text: string = typeof line?.Text === "string" ? line.Text : "";
  const romanized: string | undefined =
    typeof line?.TransliteratedText === "string" ? line.TransliteratedText : undefined;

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
  return parts.map((part, i) => {
    const syllableStart = start + (duration * elapsed) / total;
    elapsed += weights[i];
    const syllableEnd = i === parts.length - 1 ? end : start + (duration * elapsed) / total;
    return { ...part, StartTime: syllableStart, EndTime: syllableEnd };
  });
}

// A Line payload as a Syllable payload with estimated word timing.
export function SimulateKaraoke(lyrics: any): any {
  const content = Array.isArray(lyrics?.Content) ? lyrics.Content : [];
  return {
    ...lyrics,
    Type: "Syllable",
    SimulatedKaraoke: true,
    Content: content
      .filter((line: any) => line?.Type === undefined || line.Type === "Vocal")
      .map((line: any) => {
        const syllables = SimulateLineSyllables(line);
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
