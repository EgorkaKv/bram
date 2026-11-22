import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Подпись работающей сессии, как у спиннера Claude Code (docs/reference/claude-code-and-acp.md):
 * системная подпись (сжатие) → activeForm текущей задачи → глагол хода → "Working".
 * Здесь — глаголы. Список взят из claude.exe Claude Code 2.1.326 (Agent SDK 0.3.326,
 * массив рядом с функцией, читающей настройку `spinnerVerbs`).
 */
export const DEFAULT_SPINNER_VERBS: readonly string[] = [
  "Accomplishing", "Actioning", "Actualizing", "Architecting", "Baking", "Beaming", "Beboppin'",
  "Befuddling", "Billowing", "Blanching", "Bloviating", "Boogieing", "Boondoggling", "Booping",
  "Bootstrapping", "Brewing", "Bunning", "Burrowing", "Calculating", "Caramelizing", "Cascading",
  "Catapulting", "Cerebrating", "Channeling", "Choreographing", "Churning", "Clauding", "Coalescing",
  "Cogitating", "Combobulating", "Composing", "Computing", "Concocting", "Considering", "Contemplating",
  "Cooking", "Crafting", "Creating", "Crunching", "Crystallizing", "Cultivating", "Deciphering",
  "Deliberating", "Determining", "Dilly-dallying", "Discombobulating", "Doing", "Doodling", "Drizzling",
  "Ebbing", "Effecting", "Elucidating", "Embellishing", "Enchanting", "Envisioning", "Fermenting",
  "Fiddle-faddling", "Finagling", "Flambéing", "Flibbertigibbeting", "Flowing", "Flummoxing", "Fluttering",
  "Forging", "Forming", "Frolicking", "Frosting", "Gallivanting", "Galloping", "Garnishing", "Generating",
  "Gesticulating", "Germinating", "Gitifying", "Grooving", "Gusting", "Harmonizing", "Hashing", "Hatching",
  "Herding", "Honking", "Hullaballooing", "Hyperspacing", "Ideating", "Imagining", "Improvising",
  "Incubating", "Inferring", "Infusing", "Ionizing", "Jitterbugging", "Julienning", "Kerfuffling",
  "Kneading", "Leavening", "Levitating", "Lollygagging", "Manifesting", "Marinating", "Meandering",
  "Metamorphosing", "Misting", "Moonwalking", "Moseying", "Mulling", "Mustering", "Nebulizing", "Nesting",
  "Newspapering", "Noodling", "Nucleating", "Onioning", "Orbiting", "Orchestrating", "Osmosing",
  "Perambulating", "Percolating", "Perusing", "Philosophizing", "Photosynthesizing", "Polishing",
  "Pollinating", "Pondering", "Pontificating", "Pouncing", "Precipitating", "Prestidigitating", "Processing",
  "Proofing", "Propagating", "Puttering", "Puzzling", "Quantumizing", "Razzle-dazzling", "Razzmatazzing",
  "Recombobulating", "Reticulating", "Roosting", "Ruminating", "Sautéing", "Scampering", "Schlepping",
  "Scurrying", "Seasoning", "Shenaniganing", "Shimmying", "Simmering", "Skedaddling", "Sketching",
  "Slithering", "Smooshing", "Sock-hopping", "Spelunking", "Spinning", "Sprouting", "Stewing", "Sublimating",
  "Swirling", "Swooping", "Symbioting", "Synthesizing", "Tempering", "Thinking", "Thundering", "Tinkering",
  "Tomfoolering", "Topsy-turvying", "Transfiguring", "Transmogrifying", "Transmuting", "Twisting",
  "Undulating", "Unfurling", "Unraveling", "Vibing", "Waddling", "Wandering", "Warping",
  "Whatchamacalliting", "Whirlpooling", "Whirring", "Whisking", "Wibbling", "Working", "Wrangling",
  "Zesting", "Zigzagging",
];

export const FALLBACK_SPINNER_VERB = "Working";

/** Настройка `spinnerVerbs` в settings.json Claude Code. */
interface SpinnerVerbsSetting {
  mode?: "append" | "replace";
  verbs?: unknown;
}

/**
 * Глаголы с учётом `spinnerVerbs` из настроек Claude Code. Берётся объект с наивысшим
 * приоритетом: `<cwd>/.claude/settings.local.json` > `<cwd>/.claude/settings.json` >
 * `~/.claude/settings.json`. replace с пустым списком = дефолт (так делает CLI),
 * append дописывает к дефолту.
 */
export async function spinnerVerbs(cwd: string): Promise<readonly string[]> {
  const files = [
    join(cwd, ".claude", "settings.local.json"),
    join(cwd, ".claude", "settings.json"),
    join(homedir(), ".claude", "settings.json"),
  ];
  for (const file of files) {
    const setting = await readSetting(file);
    if (!setting) continue;
    const verbs = Array.isArray(setting.verbs)
      ? setting.verbs.filter((v): v is string => typeof v === "string" && v.trim() !== "")
      : [];
    if (setting.mode === "replace") return verbs.length ? verbs : DEFAULT_SPINNER_VERBS;
    return [...DEFAULT_SPINNER_VERBS, ...verbs];
  }
  return DEFAULT_SPINNER_VERBS;
}

async function readSetting(file: string): Promise<SpinnerVerbsSetting | undefined> {
  try {
    const raw = JSON.parse(await readFile(file, "utf8")) as { spinnerVerbs?: unknown };
    const s = raw?.spinnerVerbs;
    return s && typeof s === "object" && !Array.isArray(s) ? (s as SpinnerVerbsSetting) : undefined;
  } catch {
    return undefined; // файла нет или JSON с ошибкой — как будто настройки нет
  }
}

export function randomVerb(verbs: readonly string[]): string {
  return verbs[Math.floor(Math.random() * verbs.length)] ?? FALLBACK_SPINNER_VERB;
}
