import type { Component } from "solid-js";

/** Вариант раскладки в песочнице. */
export interface Variant {
  /** Буква в переключателе и в URL: ?mock=a */
  key: string;
  name: string;
  /** Идея в одну фразу. */
  summary: string;
  /** Что посмотреть / чем отличается. */
  points: string[];
  View: Component;
}
