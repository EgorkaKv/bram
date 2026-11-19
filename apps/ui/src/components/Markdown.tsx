import DOMPurify from "dompurify";
import { marked } from "marked";
import { createMemo } from "solid-js";

marked.setOptions({ gfm: true, breaks: true });

export function Markdown(props: { text: string }) {
  const html = createMemo(() =>
    DOMPurify.sanitize(marked.parse(props.text, { async: false }) as string),
  );
  // eslint-disable-next-line solid/no-innerhtml -- HTML очищен DOMPurify
  return <div class="markdown" innerHTML={html()} />;
}
