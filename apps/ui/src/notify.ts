import { createEffect, createSignal } from "solid-js";
import { inboxCount, live, synced } from "./live.ts";
import { loadSessionTitles, sessionTitle } from "./titles.ts";

const isTauri = "__TAURI_INTERNALS__" in window;

/** Окно (вкладка) в фокусе: пока да, системных уведомлений не шлём. */
const [windowFocused, setWindowFocused] = createSignal(document.hasFocus());
window.addEventListener("focus", () => setWindowFocused(true));
window.addEventListener("blur", () => setWindowFocused(false));
export { windowFocused };

/** Разрешение Web Notification API в браузере. В Tauri разрешением занимается плагин. */
const [webPermission, setWebPermission] = createSignal<NotificationPermission | "unsupported">(
  isTauri ? "granted" : "Notification" in window ? Notification.permission : "unsupported",
);
export { webPermission };

/** Вызывать только из обработчика жеста пользователя (клик). */
export async function requestWebPermission(): Promise<void> {
  if (isTauri || !("Notification" in window)) return;
  setWebPermission(await Notification.requestPermission());
}

async function show(title: string, body: string | undefined, tag: string): Promise<void> {
  try {
    if (isTauri) {
      const n = await import("@tauri-apps/plugin-notification");
      let granted = await n.isPermissionGranted();
      if (!granted) granted = (await n.requestPermission()) === "granted";
      if (granted) n.sendNotification({ title, body });
      const { getCurrentWindow, UserAttentionType } = await import("@tauri-apps/api/window");
      await getCurrentWindow().requestUserAttention(UserAttentionType.Informational);
    } else if ("Notification" in window && Notification.permission === "granted") {
      new Notification(title, { body, tag });
    }
  } catch (err) {
    console.warn("Bram: не удалось показать уведомление", err);
  }
}

function clip(text: string | undefined, max = 200): string | undefined {
  if (!text) return undefined;
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/**
 * Системные уведомления о новых разрешениях и записях «Входящих» + счётчик в заголовке вкладки.
 * Вызывать один раз внутри корня Solid (из App).
 */
export function setupNotifications(): void {
  // id, о которых уже знаем. Пока снимок после (пере)подключения не взят,
  // всё приходящее считаем старым и только запоминаем.
  const seen = new Set<string>();

  createEffect(() => {
    const ready = synced();
    const notify = () => ready && !document.hasFocus();

    for (const p of Object.values(live.permissions)) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      if (!notify()) continue;
      const { id, title, sessionId, projectId } = p;
      void (async () => {
        if (!sessionTitle(sessionId)) await loadSessionTitles(projectId);
        const session = sessionTitle(sessionId) ?? live.inbox.find((i) => i.sessionId === sessionId)?.title;
        await show(`Нужно решение: ${title}${session ? ` — ${session}` : ""}`, undefined, id);
      })();
    }

    for (const item of live.inbox) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      if (!notify()) continue;
      void show(`${item.kind === "error" ? "Ошибка" : "Готово"}: ${item.title}`, clip(item.preview), item.id);
    }
  });

  createEffect(() => {
    const n = inboxCount();
    document.title = n > 0 ? `(${n}) Bram` : "Bram";
  });
}
