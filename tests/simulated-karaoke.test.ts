import { describe, expect, test } from "bun:test";
import { SimulateKaraoke, SimulateLineSyllables, SplitWords } from "../src/utils/Lyrics/SimulatedKaraoke.ts";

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
