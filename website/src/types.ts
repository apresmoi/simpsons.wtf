export interface Step {
  id: string;
  type: "dialogue" | "pause" | "action";
  character: string;
  text: string;
  duration: number;
  visualId: string | null;
  sound: boolean;
  take: string | null;
  prevTake: string | null;
}
export interface Clip {
  key: string;
  type: string;
  character: string;
  text: string;
  videoId: string;
  sourceId: string;
  start: number;
  end: number;
  srcStart: number;
  srcEnd: number;
  stepId: string;
  tokenFrom?: number;
  tokenTo?: number;
  adjusted?: boolean;
}
export interface Plan {
  id: string;
  clips: Clip[];
  duration: number;
}
export interface Result {
  id: string;
  blank: boolean;
  error: string | null;
  complete: boolean;
  missing: { token: number; word: string }[];
  tokens: { raw: string; norm: string }[];
  clips: number[];
  plans: Plan[];
  planId: string;
}
export interface Visual {
  id: string;
  label: string;
  videoId: string;
  start: number;
  end: number;
}
export interface Composition {
  duration: number;
  playable: boolean;
  clips: Clip[];
  steps: Result[];
}
// Runtime algorithms remain independently tested JavaScript modules.
export type Editor = ReturnType<
  typeof import("./editor/store.mjs").createEditor
>;
