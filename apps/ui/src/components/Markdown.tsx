import DOMPurify from "dompurify";
import { marked } from "marked";
import { createMemo } from "solid-js";

marked.setOptions({ gfm: true, breaks: true });
// Зачёркивание только двойной тильдой: одиночная ~ в путях (~/.claude) у агентов
// встречается постоянно и превращала полстроки в зачёркнутый текст.
marked.use({
  tokenizer: {
    del(src) {
      const m = /^~~(?=\S)([\s\S]*?\S)~~/.exec(src);
      if (!m) return undefined;
      const text = m[1] ?? "";
      return { type: "del", raw: m[0], text, tokens: this.lexer.inlineTokens(text) };
    },
  },
});

export function Markdown(props: { text: string }) {
  const html = createMemo(() =>
    DOMPurify.sanitize(marked.parse(props.text, { async: false }) as string),
  );
  // eslint-disable-next-line solid/no-innerhtml -- HTML очищен DOMPurify
  return <div class="markdown" innerHTML={html()} />;
}
