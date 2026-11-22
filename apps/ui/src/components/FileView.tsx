import type { FileContent } from "@bram/protocol";
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { api } from "../api.ts";
import { baseName, dropStash, type FileRef, langOf, stashEdit, stashedEdit } from "../files.ts";
import { hostName } from "../hosts.ts";
import type { EditorHandle } from "./editor/codemirror.ts";
import { Markdown } from "./Markdown.tsx";

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Панель текстового файла: простая правка настроек и документов (не редактор кода).
 * Ctrl+S — сохранить; демон откажет (409), если файл изменился на диске после чтения.
 * Markdown можно посмотреть отрисованным. Редактор (CodeMirror) грузится отдельным чанком.
 */
export function FileView(props: {
  file: FileRef;
  focused?: boolean;
  onFocus?: () => void;
  onClose?: () => void;
}) {
  let host!: HTMLDivElement;
  let editor: EditorHandle | undefined;
  let disposed = false;
  const [base, setBase] = createSignal<FileContent>();
  const [loading, setLoading] = createSignal(true);
  const [loadError, setLoadError] = createSignal<string>();
  const [missing, setMissing] = createSignal(false);
  const [dirty, setDirty] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [status, setStatus] = createSignal<{ text: string; error?: boolean; conflict?: boolean }>();
  const [preview, setPreview] = createSignal(false);
  const [previewText, setPreviewText] = createSignal("");
  const lang = () => langOf(props.file.path);
  let statusTimer: ReturnType<typeof setTimeout> | undefined;

  const flash = (text: string) => {
    setStatus({ text });
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => setStatus(undefined), 2_000);
  };

  /** Показать версию файла в редакторе; text — несохранённые правки поверх неё. */
  async function show(file: FileContent, text?: string) {
    setBase(file);
    if (editor) {
      editor.reset(text ?? file.content);
      return;
    }
    const { createEditor } = await import("./editor/codemirror.ts");
    const created = await createEditor(host, {
      doc: text ?? file.content,
      saved: file.content,
      lang: lang(),
      onDirty: setDirty,
    });
    // Пока грузился чанк, панель могли закрыть.
    if (disposed) return created.destroy();
    editor = created;
    editor.focus();
  }

  async function load() {
    setLoading(true);
    setLoadError(undefined);
    setMissing(false);
    try {
      await show(await api.files.read(props.file.hostId, props.file.path));
    } catch (err) {
      const msg = errText(err);
      setMissing(/^Файла нет/.test(msg));
      setLoadError(msg);
    } finally {
      setLoading(false);
    }
  }

  onMount(() => {
    const stashed = stashedEdit(props.file);
    dropStash(props.file);
    if (stashed) {
      setLoading(false);
      void show(stashed.base, stashed.text);
    } else void load();
  });

  onCleanup(() => {
    disposed = true;
    clearTimeout(statusTimer);
    const b = base();
    // Панель закрыли не крестиком (Esc на пульт, замена другим чатом): правки сохраним в памяти.
    if (editor && b && dirty()) stashEdit(props.file, editor.text(), b);
    editor?.destroy();
  });

  // Перезагрузка страницы с несохранёнными правками — спросить браузер.
  const beforeUnload = (e: BeforeUnloadEvent) => {
    if (dirty()) e.preventDefault();
  };
  window.addEventListener("beforeunload", beforeUnload);
  onCleanup(() => window.removeEventListener("beforeunload", beforeUnload));

  async function save() {
    const b = base();
    if (!editor || !b || saving() || !dirty()) return;
    setSaving(true);
    const content = editor.text();
    try {
      const res = await api.files.write(props.file.hostId, {
        path: b.path,
        content,
        expectedMtime: b.mtime,
        bom: b.bom,
      });
      setBase({ ...b, content, mtime: res.mtime, size: res.size });
      // Пока ждали ответ, могли напечатать ещё: «изменён» — от сохранённого текста.
      if (editor.text() === content) editor.markSaved();
      flash("Сохранено");
    } catch (err) {
      const msg = errText(err);
      setStatus({ text: msg, error: true, conflict: /изменён на диске|удалён с диска/.test(msg) });
    } finally {
      setSaving(false);
    }
  }

  async function reload() {
    if (dirty() && !confirm("Несохранённые правки пропадут. Перезагрузить файл с диска?")) return;
    setStatus(undefined);
    await load();
  }

  async function create() {
    try {
      // Пустой JSON — не валидные настройки: создаём с {}.
      const content = lang() === "json" ? "{\n}\n" : "";
      await api.files.write(props.file.hostId, { path: props.file.path, content, expectedMtime: null });
      await load();
    } catch (err) {
      setLoadError(errText(err));
    }
  }

  const close = () => {
    if (dirty() && !confirm("Есть несохранённые правки. Закрыть без сохранения?")) return;
    setDirty(false); // не прятать правки в память при размонтировании
    props.onClose?.();
  };

  const togglePreview = () => {
    if (!preview() && editor) setPreviewText(editor.text());
    setPreview(!preview());
    if (!preview()) queueMicrotask(() => editor?.focus());
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void save();
    }
  };

  return (
    <section
      class="chat file-view"
      classList={{ focused: props.focused }}
      onMouseDown={() => props.onFocus?.()}
      onKeyDown={onKeyDown}
    >
      <header class="chat-head">
        <div class="chat-titles">
          <div class="chat-title">
            <Show when={dirty()}>
              <span class="file-dirty" title="Есть несохранённые правки">
                ●{" "}
              </span>
            </Show>
            {baseName(props.file.path)}
          </div>
          <div class="chat-sub">
            <Show when={props.file.hostId}>{(h) => <span>{hostName(h())} ·</span>}</Show>
            <span class="file-path" title={base()?.path ?? props.file.path}>
              {base()?.path ?? props.file.path}
            </span>
          </div>
        </div>
        <div class="chat-actions">
          <Show when={status()}>
            {(s) => (
              <span class="file-status" classList={{ error: s().error }} title={s().text}>
                {s().text}
              </span>
            )}
          </Show>
          <Show when={status()?.conflict}>
            <button class="btn small" onClick={() => void reload()} title="Открыть версию с диска">
              Перезагрузить
            </button>
          </Show>
          <Show when={lang() === "markdown" && base()}>
            <button class="btn small" classList={{ on: preview() }} onClick={togglePreview}>
              {preview() ? "Правка" : "Просмотр"}
            </button>
          </Show>
          <Show when={base()}>
            <button
              class="btn small"
              classList={{ primary: dirty() }}
              disabled={!dirty() || saving()}
              onClick={() => void save()}
              title="Сохранить (Ctrl+S)"
            >
              {saving() ? "Сохраняю…" : "Сохранить"}
            </button>
          </Show>
          <Show when={props.onClose}>
            <button class="icon" onClick={close} title="Закрыть">
              ✕
            </button>
          </Show>
        </div>
      </header>

      <Show when={loading() && !base()}>
        <div class="file-note dim">Загрузка…</div>
      </Show>
      <Show when={loadError()}>
        {(msg) => (
          <div class="file-note">
            <span class="error-text">{msg()}</span>
            <Show when={missing()}>
              <button class="btn small" onClick={() => void create()}>
                Создать файл
              </button>
            </Show>
            <Show when={!missing()}>
              <button class="btn small" onClick={() => void load()}>
                Повторить
              </button>
            </Show>
          </div>
        )}
      </Show>
      <Show when={preview()}>
        <div class="file-preview">
          <Markdown text={previewText()} />
        </div>
      </Show>
      <div class="file-editor" ref={host} hidden={preview() || !!loadError()} />
    </section>
  );
}
