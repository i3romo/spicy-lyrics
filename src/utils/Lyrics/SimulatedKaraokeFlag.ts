// deno-lint-ignore-file no-explicit-any

import { isExperimentEnabled } from "../experiments.ts";

// Whether these lyrics are drawn with simulated word timing. The fetch path
// publishes the type the animator runs on, and the applier picks the renderer;
// both ask here so they always agree.
export function UsesSimulatedKaraoke(lyrics: any): boolean {
  return lyrics?.Type === "Line" && isExperimentEnabled("simulatedKaraoke");
}

// The lyrics type the animator and scroller should run on.
export function RenderedLyricsType(lyrics: any): string {
  return UsesSimulatedKaraoke(lyrics) ? "Syllable" : lyrics?.Type;
}
