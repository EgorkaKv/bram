import { MAX_PROMPT_IMAGE_BASE64, MAX_PROMPT_IMAGES, PROMPT_IMAGE_TYPES, type PromptImage } from "@bram/protocol";
import { createEffect, createSignal, For, type JSX, on, onCleanup, onMount, Show } from "solid-js";
import { clearDraft, type DraftImage, loadDraft, saveDraft } from "../drafts.ts";

/**
 * Поле растёт вверх с текстом до ~8 строк (оптимум автора, docs/competitors/field-height.png),
 * но не выше половины чата; дальше прокручивается внутри.
 */
const MAX_HEIGHT_PX = 240;
const MAX_HEIGHT_SHARE = 0.5;

/**
 * Поле ввода сообщения агенту (как в Claude Code для VS Code): картинки и текст сверху,
 * внизу полоса настроек (children) и кнопка ↑ / ■.
 * Enter — отправить, Shift+Enter — новая строка. Пока onSend не завершён, поле заблокировано.
 * Картинки — вставкой из буфера (Ctrl+V) или перетаскиванием файлов.
 * draftKey — ключ черновика: текст и картинки переживают уход из чата, текст — и перезагрузку.
 * suggestion — вероятный следующий ответ человека (prompt suggestion Claude Code): в пустом
 * поле виден серым вместо плейсхолдера, Tab подставляет его, Esc или начало ввода прячет.
 * control — снаружи можно вернуть в поле текст и картинки (сообщение из очереди).
 */
export interface ComposerControl {
  fill(text: string, images: PromptImage[]): void;
}

export function Composer(props: {
  placeholder: string;
  onSend: (text: string, images: PromptImage[]) => Promise<unknown>;
  busy?: boolean;
  onStop?: () => void;
  autofocus?: boolean;
  draftKey?: string;
  suggestion?: string;
  control?: (c: ComposerControl) => void;
  children?: JSX.Element;
}) {
  const [text, setText] = createSignal("");
  const [images, setImages] = createSignal<DraftImage[]>([]);
  const [sending, setSending] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const [dropping, setDropping] = createSignal(false);
  let textarea: HTMLTextAreaElement | undefined;
  /** Подсказка, которую человек уже отверг (Esc или начал печатать своё). */
  const [dismissed, setDismissed] = createSignal<string>();
  const ghost = () => {
    const s = props.suggestion;
    return s && s !== dismissed() && !text() && !images().length ? s : undefined;
  };

  // Черновик: подхватываем при монтировании и при смене ключа.
  createEffect(
    on(
      () => props.draftKey,
      (key) => {
        const draft = key ? loadDraft(key) : { text: "", images: [] };
        setText(draft.text);
        setImages(draft.images);
      },
    ),
  );
  const persist = () => {
    if (props.draftKey) saveDraft(props.draftKey, { text: text(), images: images() });
  };

  // Высота по содержимому: растёт вверх (поле внизу колонки), лента над ним сжимается.
  const resize = () => {
    const el = textarea;
    if (!el) return;
    const chat = el.closest(".chat");
    const cap = Math.min(MAX_HEIGHT_PX, (chat?.clientHeight ?? window.innerHeight) * MAX_HEIGHT_SHARE);
    el.style.height = "auto";
    const full = el.scrollHeight;
    el.style.height = `${Math.min(full, cap)}px`;
    el.style.overflowY = full > cap ? "auto" : "hidden";
  };
  createEffect(on([text, ghost], () => resize()));
  onMount(() => {
    const chat = textarea?.closest(".chat");
    if (!chat) return;
    const observer = new ResizeObserver(() => resize());
    observer.observe(chat);
    onCleanup(() => observer.disconnect());
  });

  const addFiles = async (files: Blob[]) => {
    const room = MAX_PROMPT_IMAGES - images().length;
    if (room <= 0) {
      setError(`Не больше ${MAX_PROMPT_IMAGES} картинок в сообщении`);
      return;
    }
    if (files.length > room) setError(`Не больше ${MAX_PROMPT_IMAGES} картинок в сообщении: лишние пропущены`);
    else setError(undefined);
    for (const file of files.slice(0, room)) {
      try {
        const img = await toPromptImage(file);
        setImages((list) => [...list, img]);
        persist();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const removeImage = (id: string) => {
    setImages((list) => list.filter((i) => i.id !== id));
    persist();
  };

  const control: ComposerControl = {
    fill(fillText, fillImages) {
      // Своё недописанное не теряем: возвращённое сообщение встаёт перед ним.
      const mine = text().trim();
      setText(mine ? `${fillText}

${mine}` : fillText);
      const room = MAX_PROMPT_IMAGES - images().length;
      const back = fillImages.map((i) => draftImage(`data:${i.mimeType};base64,${i.data}`, i.mimeType));
      if (back.length > room) setError(`Не больше ${MAX_PROMPT_IMAGES} картинок в сообщении: лишние пропущены`);
      setImages((list) => [...back.slice(0, Math.max(0, room)), ...list]);
      persist();
      queueMicrotask(() => {
        textarea?.focus();
        resize();
      });
    },
  };
  onMount(() => props.control?.(control));

  const canSend = () => !sending() && (!!text().trim() || images().length > 0);

  const send = async () => {
    if (!canSend()) return;
    const key = props.draftKey;
    setSending(true);
    setError(undefined);
    try {
      await props.onSend(
        text().trim(),
        images().map(({ data, mimeType }) => ({ data, mimeType })),
      );
      setText("");
      setImages([]);
      if (key) clearDraft(key);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;

  return (
    <div
      class="composer"
      classList={{ dropping: dropping() }}
      onDragOver={(e) => {
        if (!hasFiles(e) || sending()) return;
        e.preventDefault();
        e.dataTransfer!.dropEffect = "copy";
        setDropping(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false);
      }}
      onDrop={(e) => {
        setDropping(false);
        if (!hasFiles(e) || sending()) return;
        e.preventDefault();
        const files = [...(e.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith("image/"));
        if (files.length) void addFiles(files);
        else setError("Перетащить можно только картинки");
      }}
    >
      <Show when={error()}>
        <div class="error-text composer-error">{error()}</div>
      </Show>
      <Show when={images().length}>
        <div class="composer-images">
          <For each={images()}>
            {(img) => (
              <div class="composer-thumb">
                <img src={img.url} alt="" />
                <button
                  class="composer-thumb-remove"
                  disabled={sending()}
                  onClick={() => removeImage(img.id)}
                  title="Убрать картинку"
                >
                  ×
                </button>
              </div>
            )}
          </For>
        </div>
      </Show>
      <textarea
        ref={(el) => {
          textarea = el;
          if (props.autofocus) queueMicrotask(() => el.focus());
        }}
        rows={2}
        placeholder={ghost() ? `${ghost()}  ⇥ Tab` : props.placeholder}
        classList={{ suggested: !!ghost() }}
        title={ghost() ? "Tab — подставить подсказку, Esc — скрыть" : undefined}
        value={text()}
        disabled={sending()}
        onInput={(e) => {
          if (e.currentTarget.value) setDismissed(props.suggestion);
          setText(e.currentTarget.value);
          persist();
        }}
        onPaste={(e) => {
          const items = [...(e.clipboardData?.items ?? [])];
          const files = items
            .filter((i) => i.kind === "file" && i.type.startsWith("image/"))
            .map((i) => i.getAsFile())
            .filter((f): f is File => f !== null);
          if (!files.length) return;
          // Скриншот — только картинка; если в буфере есть и текст (копия из документа), текст тоже вставится.
          if (!items.some((i) => i.type === "text/plain")) e.preventDefault();
          void addFiles(files);
        }}
        onKeyDown={(e) => {
          const hint = ghost();
          if (hint && e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.altKey) {
            // Подставить как обычный текст: дальше его можно править или отправить Enter.
            e.preventDefault();
            setText(hint);
            persist();
            const el = e.currentTarget;
            queueMicrotask(() => el.setSelectionRange(hint.length, hint.length));
            return;
          }
          if (hint && e.key === "Escape") {
            e.preventDefault(); // не уходить на пульт: Esc здесь только прячет подсказку
            setDismissed(hint);
            return;
          }
          if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <div class="composer-bar">
        {props.children}
        <span class="grow" />
        <Show when={props.busy && props.onStop}>
          <button class="send stop" onClick={() => props.onStop?.()} title="Прервать текущий ход агента">
            ■
          </button>
        </Show>
        <button class="send" disabled={!canSend()} onClick={() => void send()}
          title={props.busy ? "В очередь: уйдёт, когда агент закончит ход (Enter)" : "Отправить (Enter)"}
        >
          {sending() ? "…" : "↑"}
        </button>
      </div>
    </div>
  );
}

const ALLOWED: readonly string[] = PROMPT_IMAGE_TYPES;
/** Длинная сторона при пережатии: модель всё равно уменьшает картинки примерно до такого размера. */
const MAX_SIDE = 2000;

function readDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error("Не удалось прочитать файл"));
    reader.readAsDataURL(blob);
  });
}

function draftImage(url: string, mimeType: string): DraftImage {
  return {
    id: crypto.randomUUID(),
    url,
    data: url.slice(url.indexOf(",") + 1),
    mimeType: mimeType as PromptImage["mimeType"],
  };
}

/**
 * Файл → картинка для промпта. Подходящий по формату и размеру файл уходит как есть;
 * иначе (BMP, слишком большой скриншот) пережимается через canvas в PNG, а если
 * и так не влезает — в JPEG с уменьшением.
 */
async function toPromptImage(file: Blob): Promise<DraftImage> {
  if (ALLOWED.includes(file.type)) {
    const url = await readDataUrl(file);
    const img = draftImage(url, file.type);
    if (img.data.length <= MAX_PROMPT_IMAGE_BASE64) return img;
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("Не удалось открыть картинку: поддерживаются PNG, JPEG, GIF и WebP");
  }
  try {
    let scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    for (let attempt = 0; attempt < 6; attempt++) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const [type, quality] of [
        ["image/png", undefined],
        ["image/jpeg", 0.85],
      ] as const) {
        const img = draftImage(canvas.toDataURL(type, quality), type);
        if (img.data.length <= MAX_PROMPT_IMAGE_BASE64) return img;
      }
      scale *= 0.7;
    }
  } finally {
    bitmap.close();
  }
  throw new Error("Картинка слишком большая даже после сжатия");
}
