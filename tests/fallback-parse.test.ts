import { describe, expect, test } from "bun:test";
import {
  IsSameSong,
  LrcToLineLyrics,
  SameTitle,
  YrcToSyllableLyrics,
} from "../src/utils/Lyrics/Fallback/parse.ts";

describe("matching", () => {
  test("titles ignore what releases add", () => {
    expect(SameTitle("Song (feat. X)", "song")).toBe(true);
    expect(SameTitle("Song - Remastered 2011", "Song")).toBe(true);
    expect(SameTitle("心月の詩・永久の見守り", "心月の詩・永久の見守り")).toBe(true);
    expect(SameTitle("Song A", "Song B")).toBe(false);
  });

  test("an artist in another script needs a near-identical length", () => {
    const track = { title: "心月の詩・永久の見守り", artists: ["Wuthering Waves", "yanaginagi"], durationSec: 218.163 };
    expect(IsSameSong(track, { title: track.title, artists: ["鸣潮先约电台", "やなぎなぎ"], durationSec: 218.2 })).toBe(true);
    expect(IsSameSong(track, { title: track.title, artists: ["宇宙引力"], durationSec: 209 })).toBe(false);
  });

  test("a matching artist allows a few seconds", () => {
    const track = { title: "Song", artists: ["Band"], durationSec: 200 };
    expect(IsSameSong(track, { title: "Song", artists: ["The Band"], durationSec: 203 })).toBe(true);
    expect(IsSameSong(track, { title: "Song", artists: ["Band"], durationSec: 230 })).toBe(false);
  });
});

describe("LRC", () => {
  const lrc = [
    "[00:00.000] プロダクション : 鳴潮",
    "[00:00.067] ボーカル : やなぎなぎ",
    "[00:00.134] 作曲 : 金大洲",
    "[00:01.427]のぼった のぼった",
    "[00:05.379]やさしいつき",
    "[00:09.579]ねがった ねがった",
    "[00:13.532]想い あふる",
    "[00:20.000]",
    "[00:36.626]熱帯びた風",
  ].join("\n");

  test("drops leading credits and times lines from the next start", () => {
    const out = LrcToLineLyrics(lrc, 218);
    expect(out.Type).toBe("Line");
    expect(out.Content.map((l: any) => l.Text)).toEqual([
      "のぼった のぼった",
      "やさしいつき",
      "ねがった ねがった",
      "想い あふる",
      "熱帯びた風",
    ]);
    expect(out.Content[0].StartTime).toBeCloseTo(1.427);
    expect(out.Content[0].EndTime).toBeCloseTo(5.379);
    expect(out.StartTime).toBeCloseTo(1.427);
  });

  test("a line before a long break doesn't stretch over it", () => {
    const out = LrcToLineLyrics(lrc, 218);
    const before = out.Content[3];
    expect(before.EndTime).toBeLessThanOrEqual(20);
    expect(before.EndTime - before.StartTime).toBeLessThan(8);
  });

  test("repeated stamps and offsets", () => {
    const out = LrcToLineLyrics("[offset:+500]\n[00:10.00][00:30.00]chorus\n[00:20.00]verse", 60);
    expect(out.Content.map((l: any) => [l.Text, l.StartTime])).toEqual([
      ["chorus", 9.5],
      ["verse", 19.5],
      ["chorus", 29.5],
    ]);
  });

  test("credits only is no lyrics", () => {
    expect(LrcToLineLyrics("[00:00.00]作词 : A\n[00:00.10]作曲 : B")).toBeNull();
    expect(LrcToLineLyrics("[00:00.00]纯音乐，请欣赏")).toBeNull();
  });
});

describe("YRC", () => {
  test("word-timed lines with gaps between words", () => {
    const yrc = [
      '{"t":0,"c":[{"tx":"作词: "},{"tx":"A"}]}',
      "[1000,2000](1000,500,0)Hello (1500,700,0)world",
      "[4000,1000](4000,300,0)朝(4300,300,0)ま(4600,400,0)で",
    ].join("\n");
    const out = YrcToSyllableLyrics(yrc);
    expect(out.Type).toBe("Syllable");
    expect(out.Content).toHaveLength(2);
    const first = out.Content[0].Lead;
    expect(first.StartTime).toBe(1);
    expect(first.Syllables.map((s: any) => [s.Text, s.StartTime, s.EndTime, s.IsPartOfWord])).toEqual([
      ["Hello", 1, 1.5, false],
      ["world", 1.5, 2.2, false],
    ]);
    const second = out.Content[1].Lead.Syllables;
    expect(second.map((s: any) => s.IsPartOfWord)).toEqual([true, true, false]);
  });
});

describe("LRC title line", () => {
  test("a leading 'Title - Artist' line is dropped", () => {
    const lrc = "[ti:夜に駆ける]\n[00:00.00]夜に駆ける - YOASOBI\n[00:00.94]词：Ayase\n[00:01.74]沈むように溶けてゆくように";
    const out = LrcToLineLyrics(lrc, 261, "夜に駆ける");
    expect(out.Content.map((l: any) => l.Text)).toEqual(["沈むように溶けてゆくように"]);
  });
});
