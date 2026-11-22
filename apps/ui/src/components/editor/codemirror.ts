/**
 * Текстовый редактор на CodeMirror 6 — грузится отдельным чанком (import() из FileView).
 * Простая правка текстов: номера строк, подсветка JSON и Markdown, поиск, отмена.
 * Тема — тёмная VS Code в палитре styles.css.
 */
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { json, jsonParseLinter } from "@codemirror/lang-json";
import { bracketMatching, HighlightStyle, indentOnInput, syntaxHighlighting } from "@codemirror/language";
import { linter, lintGutter } from "@codemirror/lint";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { EditorState, type Extension, type Text } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import type { FileLang } from "../../files.ts";

export interface EditorOptions {
  doc: string;
  /** Текст, относительно которого считается «изменён» (по умолчанию doc). */
  saved?: string;
  lang: FileLang;
  onDirty: (dirty: boolean) => void;
}

export interface EditorHandle {
  text(): string;
  /** Текущий текст сохранён: «изменён» считается от него. */
  markSaved(): void;
  /** Новый текст файла (перезагрузка): история правок сбрасывается. */
  reset(doc: string): void;
  focus(): void;
  destroy(): void;
}

const theme = EditorView.theme(
  {
    "&": { height: "100%", backgroundColor: "var(--bg)", color: "var(--text)", fontSize: "13px" },
    "&.cm-focused": { outline: "none" },
    ".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "1.5" },
    ".cm-content": { caretColor: "#aeafad", padding: "6px 0" },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "#aeafad" },
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
      { backgroundColor: "#264f78" },
    ".cm-activeLine": { backgroundColor: "#ffffff08" },
    ".cm-selectionMatch": { backgroundColor: "#add6ff26" },
    "&.cm-focused .cm-matchingBracket": { backgroundColor: "#0064001a", outline: "1px solid #888" },
    ".cm-gutters": { backgroundColor: "var(--bg)", color: "#6e7681", border: "none" },
    ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--text)" },
    ".cm-lineNumbers .cm-gutterElement": { padding: "0 12px 0 16px" },
    ".cm-panels": { backgroundColor: "var(--bg-2)", color: "var(--text)" },
    ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border)" },
    ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--border)" },
    ".cm-searchMatch": { backgroundColor: "#623315", outline: "1px solid #d1863333" },
    ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "#9e6a03" },
    ".cm-textfield": {
      backgroundColor: "var(--bg)",
      border: "1px solid var(--border)",
      borderRadius: "4px",
      color: "var(--text)",
    },
    ".cm-button": { backgroundImage: "none", backgroundColor: "var(--bg-3)", border: "1px solid var(--border)", borderRadius: "4px" },
    ".cm-tooltip": { backgroundColor: "var(--bg-2)", border: "1px solid var(--border)", color: "var(--text)" },
    ".cm-diagnostic-error": { borderLeftColor: "var(--red)" },
  },
  { dark: true },
);

/** Цвета Dark+ из VS Code. */
const highlight = HighlightStyle.define([
  { tag: t.propertyName, color: "#9cdcfe" },
  { tag: [t.string, t.special(t.string)], color: "#ce9178" },
  { tag: t.number, color: "#b5cea8" },
  { tag: [t.bool, t.null, t.keyword, t.atom], color: "#569cd6" },
  { tag: t.comment, color: "#6a9955" },
  { tag: t.invalid, color: "#f14c4c" },
  { tag: t.heading, color: "#569cd6", fontWeight: "bold" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strong, fontWeight: "bold" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: [t.link, t.url], color: "#4daafc" },
  { tag: t.monospace, color: "#ce9178" },
  { tag: t.quote, color: "#6a9955" },
  { tag: t.list, color: "#6796e6" },
  { tag: [t.processingInstruction, t.meta, t.contentSeparator], color: "#808080" },
]);

async function language(lang: FileLang): Promise<Extension> {
  if (lang === "json") return [json(), linter(jsonParseLinter(), { delay: 400 }), lintGutter()];
  // Markdown тянет за собой HTML/CSS/JS (вставки в документе): отдельным чанком.
  if (lang === "markdown") return [(await import("@codemirror/lang-markdown")).markdown(), EditorView.lineWrapping];
  return EditorView.lineWrapping;
}

export async function createEditor(parent: HTMLElement, opts: EditorOptions): Promise<EditorHandle> {
  const lang = await language(opts.lang);
  let saved: Text;
  let dirty = false;
  const setDirty = (v: boolean) => {
    if (v !== dirty) opts.onDirty((dirty = v));
  };

  const state = (doc: string) =>
    EditorState.create({
      doc,
      extensions: [
        // CodeMirror хранит строки без \r: файл с CRLF сохраняется с CRLF.
        ...(doc.includes("\r\n") ? [EditorState.lineSeparator.of("\r\n")] : []),
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
        theme,
        syntaxHighlighting(highlight),
        lang,
        EditorView.updateListener.of((u) => {
          if (u.docChanged) setDirty(!u.state.doc.eq(saved));
        }),
      ],
    });

  const view = new EditorView({ state: state(opts.doc), parent });
  saved = opts.saved === undefined ? view.state.doc : state(opts.saved).doc;
  setDirty(!view.state.doc.eq(saved));

  return {
    text: () => view.state.sliceDoc(),
    markSaved() {
      saved = view.state.doc;
      setDirty(false);
    },
    reset(doc) {
      view.setState(state(doc));
      saved = view.state.doc;
      setDirty(false);
    },
    focus: () => view.focus(),
    destroy: () => view.destroy(),
  };
}
