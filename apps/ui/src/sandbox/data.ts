/**
 * Фейковые данные песочницы интерфейса (`?mock`). Демон не нужен.
 * Состояние «живёт»: агенты работают, заканчивают ходы, просят разрешения.
 * Всё здесь — выдумка ради вёрстки, к протоколу демона не привязано.
 */
import { createStore, produce } from "solid-js/store";

export type Status = "starting" | "running" | "awaiting" | "idle" | "error";

export interface MProject {
  id: string;
  name: string;
  /** Цвет проекта: приглушённый, почти серый — проекты различаем по имени, а не по цвету. */
  color: string;
  path: string;
  branch: string;
  /** В рабочем наборе (те 2–5 проектов, в которых я сейчас). */
  active: boolean;
}

export type MItem =
  | { kind: "user"; text: string }
  | { kind: "assistant"; text: string }
  | { kind: "thinking"; text: string }
  | { kind: "tool"; name: string; summary: string; output?: string; diff?: string; error?: boolean }
  | {
      kind: "permission";
      id: string;
      tool: string;
      title: string;
      input: string;
      /** Чем ответили; нет = ждёт. */
      answer?: string;
    }
  | { kind: "system"; text: string; error?: boolean };

export interface MSession {
  id: string;
  projectId: string;
  title: string;
  status: Status;
  /** Что агент делает прямо сейчас (для «на ладони»). */
  now?: string;
  /** Начало последнего ответа агента / текст ошибки. */
  preview: string;
  /** Время последней активности, ms. */
  updatedAt: number;
  /** Закончила ход, а я ещё не открыл результат. */
  unread: boolean;
  conductor?: boolean;
  parentId?: string;
  model: string;
  mode: Mode;
  /** Заполненность контекста, %. */
  context: number;
  items: MItem[];
  /**
   * В рабочем наборе: попадает сама, когда сессию запускаешь или пишешь в неё,
   * уходит только вручную («убрать»). Суб-сессии — по дирижёру.
   */
  working: boolean;
  /** Побочные вопросы (/btw): не попадают в основную ленту. */
  btw: { q: string; a?: string }[];
}

export type Mode = "ask" | "accept-edits" | "plan" | "bypass";
export const MODES: { id: Mode; label: string }[] = [
  { id: "ask", label: "Спрашивать перед правками" },
  { id: "accept-edits", label: "Принимать правки" },
  { id: "plan", label: "Режим плана" },
  { id: "bypass", label: "Без вопросов" },
];
export const MODELS = ["Opus 5.5", "Sonnet 5.5", "Haiku 5.5"];

const MIN = 60_000;
const t0 = Date.now();
const ago = (minutes: number) => t0 - minutes * MIN;

// ── Проекты ────────────────────────────────────────────────────────

const projects: MProject[] = [
  { id: "bram", name: "Bram", color: "#8b95a7", path: "C:\\Users\\User\\Projects\\Bram", branch: "master", active: true },
  { id: "shop", name: "shop-api", color: "#a8939a", path: "C:\\Users\\User\\Projects\\shop-api", branch: "feat/pg17", active: true },
  { id: "land", name: "landing", color: "#93a38f", path: "C:\\Users\\User\\Projects\\landing", branch: "main", active: true },
  { id: "ml", name: "ml-pipeline", color: "#a59d8b", path: "D:\\work\\ml-pipeline", branch: "ranker-v3", active: false },
  { id: "dots", name: "dotfiles", color: "#9a93a8", path: "C:\\Users\\User\\dotfiles", branch: "main", active: false },
  { id: "blog", name: "blog", color: "#8fa1a8", path: "C:\\Users\\User\\Projects\\blog", branch: "main", active: false },
  { id: "infra", name: "infra", color: "#a8998f", path: "C:\\Users\\User\\Projects\\infra", branch: "main", active: false },
  { id: "crm", name: "old-crm", color: "#979aa3", path: "D:\\archive\\old-crm", branch: "develop", active: false },
];

// ── Ленты ──────────────────────────────────────────────────────────

const richChat: MItem[] = [
  { kind: "user", text: "Собери релиз 0.2: changelog, сборка установщика и обновить лендинг. Раздай по суб-сессиям." },
  { kind: "thinking", text: "Три независимые части. Changelog и сборка — в Bram, лендинг — в другом проекте, его тоже можно отдать суб-сессии." },
  {
    kind: "assistant",
    text: "План:\n\n1. **Changelog и версия** — суб-сессия в `Bram`.\n2. **Сборка установщика** — суб-сессия в `Bram`, после changelog.\n3. **Лендинг под 0.2** — суб-сессия в `landing`.\n\nЗапускаю.",
  },
  { kind: "tool", name: "bram.start_session", summary: "Bram · Changelog и версия 0.2", output: "sessionId: 7f3c…a1" },
  { kind: "tool", name: "bram.start_session", summary: "Bram · Сборка установщика", output: "sessionId: 91be…04" },
  { kind: "tool", name: "bram.start_session", summary: "landing · Обновить лендинг под 0.2", output: "sessionId: c2d8…5e" },
  { kind: "tool", name: "bram.wait", summary: "Жду суб-сессии (1 из 3 готова)", output: "Changelog и версия: готово.\nСборка установщика: работает.\nЛендинг: ждёт разрешения." },
];

function genericChat(title: string, status: Status, preview: string): MItem[] {
  const items: MItem[] = [
    { kind: "user", text: title + ". Сначала посмотри, как сейчас устроено, потом предложи и сделай." },
    { kind: "tool", name: "Grep", summary: '"' + title.split(" ")[0]!.toLowerCase() + '" в src/', output: "src/index.ts:12\nsrc/server/routes.ts:88\nsrc/server/db.ts:41" },
    { kind: "tool", name: "Read", summary: "src/server/routes.ts", output: "(212 строк)" },
    {
      kind: "assistant",
      text: "Посмотрел. Основная логика в `src/server/routes.ts`, хранение — в `db.ts`. Предлагаю:\n\n- вынести запросы в отдельный модуль;\n- добавить тест на крайний случай;\n- поправить обработку ошибок.\n\nДелаю.",
    },
    {
      kind: "tool",
      name: "Edit",
      summary: "src/server/routes.ts",
      diff: "@@ -84,7 +84,9 @@\n   const rows = await db.query(sql, params);\n-  return rows;\n+  if (!rows.length) return [];\n+  return rows.map(normalize);\n }",
    },
    { kind: "tool", name: "Bash", summary: "bun test", output: "42 pass\n0 fail\nRan 42 tests across 7 files. [1.83s]" },
  ];
  if (status === "idle") items.push({ kind: "assistant", text: preview });
  if (status === "error") items.push({ kind: "system", text: preview, error: true });
  return items;
}

// ── Сессии ─────────────────────────────────────────────────────────

let seq = 0;
function s(p: Partial<MSession> & Pick<MSession, "projectId" | "title" | "status">): MSession {
  const preview = p.preview ?? "";
  return {
    id: p.id ?? `s${++seq}`,
    updatedAt: ago(1),
    unread: false,
    model: "Opus 5.5",
    mode: "accept-edits",
    context: 20 + ((seq * 17) % 60),
    items: p.items ?? genericChat(p.title, p.status, preview),
    working: p.working ?? (p.status !== "idle" || !!p.unread),
    btw: [],
    ...p,
    preview,
  };
}

const sessions: MSession[] = [
  // Bram: дирижёр релиза и его суб-сессии (одна — в другом проекте).
  s({
    id: "rel",
    projectId: "bram",
    title: "Релиз 0.2",
    status: "running",
    conductor: true,
    now: "Жду суб-сессии · 1 из 3 готова",
    preview: "Запустил три суб-сессии, жду.",
    items: richChat,
    context: 34,
  }),
  s({
    id: "rel-log",
    projectId: "bram",
    parentId: "rel",
    title: "Changelog и версия 0.2",
    status: "idle",
    preview: "Готово: CHANGELOG.md, версия 0.2.0 в трёх package.json и tauri.conf.json.",
    updatedAt: ago(4),
    model: "Sonnet 5.5",
  }),
  s({
    id: "rel-build",
    projectId: "bram",
    parentId: "rel",
    title: "Сборка установщика",
    status: "running",
    now: "Bash · bun run desktop:build",
    model: "Sonnet 5.5",
  }),
  s({
    id: "rel-land",
    projectId: "land",
    parentId: "rel",
    title: "Обновить лендинг под 0.2",
    status: "awaiting",
    now: "Bash · npm run deploy:preview",
    model: "Sonnet 5.5",
    mode: "ask",
  }),
  s({
    id: "sidecar",
    projectId: "bram",
    title: "Релизная сборка Tauri: демон как sidecar",
    status: "error",
    preview: "Процесс агента завершился: exit code 1 (ENOENT: bun.exe не найден в PATH сборки)",
    updatedAt: ago(12),
    unread: true,
  }),
  s({
    id: "ws",
    projectId: "bram",
    working: true,
    title: "Переподключение WS после сна ноутбука",
    status: "idle",
    preview: "Починил: heartbeat теперь ловит мёртвое соединение за 15 с, UI сам переподключается.",
    updatedAt: ago(38),
  }),
  // shop-api
  s({
    id: "pg",
    projectId: "shop",
    title: "Миграция заказов на Postgres 17",
    status: "running",
    now: "Bash · bun test orders",
    updatedAt: ago(0),
    context: 71,
  }),
  s({
    id: "pr142",
    projectId: "shop",
    title: "Ревью PR #142: скидки по промокодам",
    status: "awaiting",
    now: "WebFetch · github.com/acme/shop-api/pull/142",
    mode: "ask",
  }),
  s({
    id: "idx",
    projectId: "shop",
    title: "Индексы для поиска товаров",
    status: "idle",
    preview: "Добавил 3 индекса, поиск по каталогу: 40 мс → 6 мс. Миграция в `migrations/0042_search_idx.sql`.",
    updatedAt: ago(7),
    unread: true,
  }),
  // landing
  s({
    id: "hero",
    projectId: "land",
    title: "Новая hero-секция",
    status: "running",
    now: "Edit · src/sections/Hero.astro",
    model: "Sonnet 5.5",
  }),
];

/** История: старые сессии проектов, для дерева/поиска. */
const historyTitles: Record<string, string[]> = {
  bram: [
    "Каркас командного пункта",
    "ACP: разрешения и отмена",
    "Входящие и уведомления",
    "Дирижёр: MCP-инструменты",
    "Регистр буквы диска в cwd",
    "Сайдбар: группировка суб-сессий",
    "Инкрементальный парсинг JSONL",
  ],
  shop: ["Webhooks Stripe", "Rate limit на /search", "Падение на пустой корзине", "OpenAPI-схема"],
  land: ["Тёмная тема", "Форма подписки", "Lighthouse 100"],
  ml: ["Фичи для ранжировщика", "Ускорить загрузку датасета"],
  dots: ["Настроить wezterm"],
  blog: ["Пост про ACP"],
  infra: ["Terraform для VM", "Бэкапы Postgres"],
  crm: ["Экспорт клиентов в CSV"],
};
for (const [projectId, titles] of Object.entries(historyTitles)) {
  titles.forEach((title, i) =>
    sessions.push(
      s({
        projectId,
        title,
        status: "idle",
        preview: "Сделано.",
        updatedAt: ago(60 * (3 + i * 7) + i * 13),
      }),
    ),
  );
}

// Запросы разрешений у ждущих сессий — сразу в ленте.
for (const x of sessions) {
  if (x.status !== "awaiting") continue;
  const p =
    x.id === "pr142"
      ? { tool: "WebFetch", title: "github.com/acme/shop-api/pull/142", input: '{\n  "url": "https://github.com/acme/shop-api/pull/142.diff"\n}' }
      : { tool: "Bash", title: "npm run deploy:preview", input: '{\n  "command": "npm run deploy:preview",\n  "description": "Выложить превью лендинга"\n}' };
  x.items = [...x.items, { kind: "permission", id: `p-${x.id}`, ...p }];
}

// ── Стор ───────────────────────────────────────────────────────────

export const [db, setDb] = createStore({ projects, sessions, now: Date.now() });

export const project = (id: string) => db.projects.find((p) => p.id === id);
export const session = (id: string) => db.sessions.find((x) => x.id === id);
export const childrenOf = (id: string) => db.sessions.filter((x) => x.parentId === id);

/** Есть ли у сессии неотвеченный запрос разрешения. */
export const pendingPermission = (x: MSession) =>
  x.items.find((i): i is Extract<MItem, { kind: "permission" }> => i.kind === "permission" && !i.answer);

/** В рабочем наборе. Суб-сессия — вместе со своим дирижёром. */
export function isActive(x: MSession): boolean {
  return x.parentId ? !!session(x.parentId)?.working : x.working;
}

/** Мой ход: агент закончил, я уже посмотрел, он ждёт сообщения. */
export const myTurn = (x: MSession) => x.status === "idle" && !x.unread;

const ATTENTION: Record<Status, number> = { awaiting: 0, error: 1, running: 3, starting: 4, idle: 5 };
/** Чем меньше, тем срочнее нужен человек. Непрочитанный результат — между ошибкой и работой. */
export function attention(x: MSession): number {
  if (x.status === "idle" && x.unread) return 2;
  return ATTENTION[x.status];
}
export const byAttention = (a: MSession, b: MSession) =>
  attention(a) - attention(b) || b.updatedAt - a.updatedAt;

/** Статус дирижёра вместе с суб-сессиями: самый требовательный. */
export function groupAttention(x: MSession): number {
  return Math.min(attention(x), ...childrenOf(x.id).map(attention));
}

/** Проекты, в которых есть рабочие сессии (или добавленные вручную в вариантах A–C). */
export const activeProjects = () =>
  db.projects.filter((p) => p.active || db.sessions.some((x) => x.projectId === p.id && !x.parentId && x.working));

/** Сессии рабочего набора верхнего уровня (суб-сессии — внутри дирижёров). */
export function activeTop(projectId?: string): MSession[] {
  return db.sessions
    .filter((x) => !x.parentId && x.working && (!projectId || x.projectId === projectId))
    .sort(byAttention);
}

/** Все сессии рабочего набора плоским списком, включая суб-сессии. */
export function activeAll(): MSession[] {
  return db.sessions.filter(isActive).sort(byAttention);
}

export function historyOf(projectId: string): MSession[] {
  return db.sessions
    .filter((x) => x.projectId === projectId && !x.parentId && !isActive(x))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function counts() {
  const all = activeAll();
  return {
    awaiting: all.filter((x) => x.status === "awaiting").length,
    error: all.filter((x) => x.status === "error").length,
    done: all.filter((x) => x.status === "idle" && x.unread).length,
    running: all.filter((x) => x.status === "running" || x.status === "starting").length,
  };
}

export function timeAgo(ts: number): string {
  const m = Math.floor((db.now - ts) / MIN);
  if (m < 1) return "сейчас";
  if (m < 60) return `${m} мин`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} ч`;
  return `${Math.floor(h / 24)} д`;
}

export const STATUS_LABEL: Record<Status, string> = {
  starting: "Запускается",
  running: "Работает",
  awaiting: "Ждёт решения",
  idle: "Готова",
  error: "Ошибка",
};

/** Подпись под заголовком в «на ладони»: что происходит или чем кончилось. */
export function statusLine(x: MSession): string {
  if (x.status === "awaiting") {
    const p = pendingPermission(x);
    return p ? `Разрешить? ${p.title}` : (x.now ?? "Ждёт решения");
  }
  if (x.status === "running" || x.status === "starting") return x.now ?? STATUS_LABEL[x.status];
  return x.preview || STATUS_LABEL[x.status];
}

// ── Действия ───────────────────────────────────────────────────────

function patch(id: string, fn: (x: MSession) => void) {
  setDb(
    "sessions",
    (x) => x.id === id,
    produce((x) => {
      fn(x);
      x.updatedAt = Date.now();
    }),
  );
}

export function markRead(id: string) {
  const x = session(id);
  if (x?.unread) setDb("sessions", (y) => y.id === id, "unread", false);
}

export function send(id: string, text: string) {
  patch(id, (x) => {
    x.items.push({ kind: "user", text });
    x.working = true;
    x.status = "running";
    x.now = "Думает…";
    x.unread = false;
  });
  setTimeout(() => patch(id, (x) => x.items.push({ kind: "tool", name: "Read", summary: "src/index.ts", output: "(64 строки)" })), 1200);
  setTimeout(() => finish(id, "Понял. Это песочница, поэтому отвечаю заглушкой — но лента, статус и «на ладони» обновились по-настоящему."), 3500);
}

function finish(id: string, text: string) {
  patch(id, (x) => {
    x.items.push({ kind: "assistant", text });
    x.status = "idle";
    x.now = undefined;
    x.preview = text;
    x.unread = true;
  });
}

export function answerPermission(id: string, permId: string, answer: string) {
  patch(id, (x) => {
    const p = x.items.find((i) => i.kind === "permission" && i.id === permId);
    if (p?.kind === "permission") p.answer = answer;
    x.status = answer.startsWith("Нет") ? "idle" : "running";
    x.now = answer.startsWith("Нет") ? undefined : `${p?.kind === "permission" ? p.tool : "Bash"} · выполняется`;
    if (x.status === "idle") x.preview = "Остановился: ты отклонил действие.";
  });
}

export function stop(id: string) {
  patch(id, (x) => {
    x.items.push({ kind: "system", text: "Ход прерван." });
    x.status = "idle";
    x.now = undefined;
  });
}

export function setMode(id: string, mode: Mode) {
  setDb("sessions", (x) => x.id === id, "mode", mode);
}
export function setModel(id: string, model: string) {
  setDb("sessions", (x) => x.id === id, "model", model);
}

/** Варианты A–C: проект в набор / из набора (убрать = убрать все его сессии). */
export function toggleProject(id: string, active?: boolean) {
  const on = active ?? !project(id)?.active;
  setDb("projects", (p) => p.id === id, "active", on);
  if (!on) setDb("sessions", (x) => x.projectId === id && !x.parentId, "working", false);
}

/** Убрать из рабочего набора (только вручную). */
export function dismiss(id: string) {
  setDb("sessions", (x) => x.id === id, "working", false);
}
/** Взять в рабочий набор (например, сессию из истории). */
export function take(id: string) {
  setDb("sessions", (x) => x.id === id, "working", true);
}

/** Побочный вопрос: ответ приходит отдельно, основная лента не меняется. */
export function askBtw(id: string, q: string) {
  setDb("sessions", (x) => x.id === id, "btw", (list) => [...list, { q }]);
  setTimeout(() => {
    setDb(
      "sessions",
      (x) => x.id === id,
      "btw",
      (list) => list.map((b, i) => (i === list.length - 1 && !b.a ? { ...b, a: "Коротко: да, это безопасно — агент правит только `routes.ts`, тесты его покрывают. (Песочница: ответ-заглушка.)" } : b)),
    );
  }, 1500);
}

/** Поиск по всем сессиям всех проектов, включая историю. */
export function searchSessions(q: string): MSession[] {
  const t = q.trim().toLowerCase();
  const list = db.sessions.filter((x) => !x.parentId || t);
  if (!t) return [...list].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 12);
  return list
    .filter(
      (x) =>
        x.title.toLowerCase().includes(t) ||
        project(x.projectId)?.name.toLowerCase().includes(t) ||
        x.items.some((i) => i.kind === "user" && i.text.toLowerCase().includes(t)),
    )
    .sort((a, b) => Number(b.working) - Number(a.working) || b.updatedAt - a.updatedAt)
    .slice(0, 30);
}

export function newSession(projectId: string, text: string): string {
  const x = s({ projectId, title: text.slice(0, 60), status: "running", now: "Думает…", items: [{ kind: "user", text }] });
  setDb("sessions", (list) => [...list, x]);
  setTimeout(() => finish(x.id, "Это новая сессия в песочнице: агент «ответил» через пару секунд."), 4000);
  return x.id;
}

// ── Имитация жизни ─────────────────────────────────────────────────

const ACTIONS = [
  ["Read", "src/server/orders.ts"],
  ["Grep", '"discount" в src/'],
  ["Edit", "src/server/orders.ts"],
  ["Bash", "bun test"],
  ["Bash", "bun run typecheck"],
  ["Glob", "src/**/*.astro"],
  ["Edit", "src/sections/Hero.astro"],
  ["Read", "package.json"],
] as const;

const PERMISSIONS = [
  { tool: "Bash", title: "rm -rf dist && bun run build", input: '{\n  "command": "rm -rf dist && bun run build"\n}' },
  { tool: "Bash", title: "git push origin feat/pg17", input: '{\n  "command": "git push origin feat/pg17"\n}' },
  { tool: "WebFetch", title: "https://registry.npmjs.org/astro", input: '{\n  "url": "https://registry.npmjs.org/astro"\n}' },
];

let tick = 0;
function simulate() {
  tick++;
  setDb("now", Date.now());
  for (const x of db.sessions) {
    if (x.status === "starting" && tick % 3 === 0) {
      patch(x.id, (y) => {
        y.status = "running";
        y.now = "Read · README.md";
      });
    } else if (x.status === "running" && !x.conductor && x.id !== "pg") {
      const r = (tick * 7 + x.id.length * 13) % 20;
      if (r < 9) {
        const [name, summary] = ACTIONS[(tick + x.id.length) % ACTIONS.length]!;
        patch(x.id, (y) => {
          y.items.push({ kind: "tool", name, summary, output: "ok" });
          y.now = `${name} · ${summary}`;
          y.context = Math.min(95, y.context + 1);
        });
      } else if (r === 13 && tick % 4 === 0) {
        const p = PERMISSIONS[tick % PERMISSIONS.length]!;
        patch(x.id, (y) => {
          y.items.push({ kind: "permission", id: `p${tick}`, ...p });
          y.status = "awaiting";
          y.now = `${p.tool} · ${p.title}`;
        });
      } else if (r === 17) {
        finish(x.id, "Готово. Изменения в 3 файлах, тесты зелёные. Посмотри диф перед коммитом.");
      }
    } else if (x.status === "running" && x.id === "pg") {
      // «Долгая» сессия: всегда работает, только меняет текущее действие.
      const [name, summary] = ACTIONS[tick % 4]!;
      if (tick % 2 === 0) patch(x.id, (y) => (y.now = `${name} · ${summary}`));
    }
  }
}

let timer: ReturnType<typeof setInterval> | undefined;
/** Включить/выключить «жизнь» (выключение удобно, когда верстаешь конкретное состояние). */
export function setSimulation(on: boolean) {
  if (on && !timer) timer = setInterval(simulate, 2500);
  if (!on && timer) {
    clearInterval(timer);
    timer = undefined;
  }
}
