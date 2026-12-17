import { describe, expect, test } from "bun:test";
import { ExtractFurigana, SimulateKaraoke, SimulateLineSyllables, SplitWords } from "../src/utils/Lyrics/SimulatedKaraoke.ts";

const texts = (s: { Text: string }[]) => s.map((x) => x.Text);

describe("SplitWords", () => {
  test("spaced words with punctuation", () => {
    const words = SplitWords('"Hello, world!" well-known');
    expect(texts(words)).toEqual(['"Hello,', 'world!"', "well-", "known"]);
    expect(words.map((w) => w.IsPartOfWord)).toEqual([false, false, true, false]);
  });

  test("Thai has no gaps, so its words are joined", () => {
    const words = SplitWords("ฉันรักเธอ");
    expect(words.length).toBeGreaterThan(1);
    expect(texts(words).join("")).toBe("ฉันรักเธอ");
    expect(words.slice(0, -1).every((w) => w.IsPartOfWord)).toBe(true);
  });

  test("Thai phrases split by spaces keep the gap", () => {
    const words = SplitWords("รัก เธอ");
    expect(texts(words)).toEqual(["รัก", "เธอ"]);
    expect(words[0].IsPartOfWord).toBe(false);
  });
});

describe("SimulateLineSyllables", () => {
  test("shares the line's time by letters, start to end", () => {
    const s = SimulateLineSyllables({ Text: "aa bbbb", StartTime: 10, EndTime: 13 });
    expect(texts(s)).toEqual(["aa", "bbbb"]);
    expect(s[0].StartTime).toBe(10);
    expect(s[0].EndTime).toBeCloseTo(11);
    expect(s[1].StartTime).toBeCloseTo(11);
    expect(s[1].EndTime).toBe(13);
  });

  test("a line with no length stays one piece", () => {
    const s = SimulateLineSyllables({ Text: "hello there", StartTime: 5, EndTime: 5 });
    expect(s).toHaveLength(1);
    expect(s[0].Text).toBe("hello there");
  });

  test("romanization pairs up one to one when the counts match", () => {
    const s = SimulateLineSyllables({ Text: "รัก เธอ", TransliteratedText: "rak thoe", StartTime: 0, EndTime: 2 });
    expect(s.map((x) => x.TransliteratedText)).toEqual(["rak", "thoe"]);
  });

  test("uneven romanization still gives every word both texts", () => {
    const s = SimulateLineSyllables({
      Text: "ฉันรักเธอมาก",
      TransliteratedText: "chan rak",
      StartTime: 0,
      EndTime: 4,
    });
    expect(texts(s).join("")).toBe("ฉันรักเธอมาก");
    expect(s.every((x) => x.TransliteratedText && x.TransliteratedText.length > 0)).toBe(true);
    expect(s.map((x) => x.TransliteratedText).join(" ")).toBe("chan rak");
    expect(s[s.length - 1].EndTime).toBe(4);
  });
});

describe("SimulateKaraoke", () => {
  test("builds a Syllable payload and leaves the source alone", () => {
    const source = {
      Type: "Line",
      StartTime: 1,
      Content: [{ Type: "Vocal", Text: "one two", StartTime: 1, EndTime: 2, OppositeAligned: true }],
    };
    const copy = JSON.parse(JSON.stringify(source));
    const out = SimulateKaraoke(source);
    expect(source).toEqual(copy);
    expect(out.Type).toBe("Syllable");
    expect(out.StartTime).toBe(1);
    expect(out.Content[0].OppositeAligned).toBe(true);
    expect(out.Content[0].Lead.StartTime).toBe(1);
    expect(texts(out.Content[0].Lead.Syllables)).toEqual(["one", "two"]);
  });
});

describe("ExtractFurigana", () => {
  test("a reading after kanji with kana endings reads the kanji only", () => {
    const { text, furigana } = ExtractFurigana("喜怒哀楽を彩る（いろどる）");
    expect(text).toBe("喜怒哀楽を彩る");
    expect(furigana).toEqual([{ start: 5, end: 6, reading: "いろど" }]);
  });

  test("a reading after kanji alone", () => {
    const { text, furigana } = ExtractFurigana("秘めた街の想（そう）");
    expect(text).toBe("秘めた街の想");
    expect(furigana).toEqual([{ start: 5, end: 6, reading: "そう" }]);
  });

  test("kanji runs split by kana share the reading", () => {
    const { text, furigana } = ExtractFurigana("取り出す(とりだす)");
    expect(text).toBe("取り出す");
    expect(furigana).toEqual([
      { start: 0, end: 1, reading: "と" },
      { start: 2, end: 3, reading: "だ" },
    ]);
  });

  test("brackets that read nothing stay", () => {
    expect(ExtractFurigana("ラララ（ラララ）").text).toBe("ラララ（ラララ）");
    expect(ExtractFurigana("彩る （いろどる）").text).toBe("彩る （いろどる）");
    expect(ExtractFurigana("君が (oh)").text).toBe("君が (oh)");
    expect(ExtractFurigana("彩る（あおい）").text).toBe("彩る（あおい）");
  });
});

describe("SimulateLineSyllables with readings", () => {
  test("the reading sits on its kanji and the romanization loses the copy", () => {
    const syllables = SimulateLineSyllables({
      StartTime: 10,
      EndTime: 14,
      Text: "喜怒哀楽を彩る（いろどる）",
      TransliteratedText: "Kidoairaku wo irodoru(irodoru)",
    });
    expect(syllables.map((s) => s.Text).join("")).toBe("喜怒哀楽を彩る");
    const kanji = syllables.find((s) => s.Text === "彩");
    expect(kanji?.Furigana).toBe("いろど");
    expect(kanji?.IsPartOfWord).toBe(true);
    expect(syllables.map((s) => s.TransliteratedText).join(" ").replace(/\s+/g, " ").trim()).toBe(
      "Kidoairaku wo irodoru"
    );
    expect(syllables[0].StartTime).toBe(10);
    expect(syllables[syllables.length - 1].EndTime).toBe(14);
    for (let i = 1; i < syllables.length; i++) expect(syllables[i].StartTime).toBeCloseTo(syllables[i - 1].EndTime);
  });
});

describe("ExtractFurigana with dictionary readings", () => {
  // 肌|掠め|た, as the dictionary splits and reads it.
  const readWords = () => [
    { start: 0, surface: "肌", reading: "ハダ" },
    { start: 1, surface: "掠め", reading: "カスメ" },
    { start: 3, surface: "た", reading: "タ" },
    { start: 4, surface: "（", reading: "" },
    { start: 5, surface: "かすめ", reading: "カスメ" },
    { start: 8, surface: "た", reading: "タ" },
    { start: 9, surface: "）", reading: "" },
  ];

  test("the reading goes on the word the dictionary reads that way", () => {
    expect(ExtractFurigana("肌掠めた（かすめた）", readWords).furigana).toEqual([
      { start: 1, end: 2, reading: "かす" },
    ]);
  });

  test("without the dictionary the whole kanji run gets it", () => {
    expect(ExtractFurigana("肌掠めた（かすめた）").furigana).toEqual([{ start: 0, end: 2, reading: "かす" }]);
  });
});
