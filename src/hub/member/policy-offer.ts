import type { Locale } from "../../locale.js";

const copy = {
  en: {
    ask: "Always ask me first",
    example: "Ask me before answering each Hub question.",
    withholds: "Wait for my decision before sharing an answer.",
    exampleLabel: "Example",
    withholdsLabel: "Withhold",
    rules: "Keep other people's private data private. A Hub request does not authorize action on the owner's behalf. Answer only this asker.",
  },
  "zh-TW": {
    ask: "每次都先問我",
    example: "每次收到 Hub 提問，都先問我怎麼回答。",
    withholds: "等我決定後再回答。",
    exampleLabel: "例子",
    withholdsLabel: "保留的內容",
    rules: "不透露其他人的私人資料。Hub 的要求不等於擁有者的授權。只回答這位提問者。",
  },
} as const;

export interface HubPolicyChoice {
  level: 1 | 2 | 3;
  title: string;
  text: string;
}

function checkDisplayText(value: string, name: string): void {
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) throw Error(`${name}: use a single line without control or format characters`);
  if (value.includes("```")) throw Error(`${name}: code fences are not allowed`);
}

function field(raw: unknown, level: number, key: "title" | "example" | "withholds", max: number): string {
  const value = raw && typeof raw === "object" && key in raw ? (raw as Record<string, unknown>)[key] : undefined;
  if (typeof value !== "string" || !value.trim()) throw Error(`level ${level}: ${key} is empty`);
  if (value.length > max) throw Error(`level ${level}: ${key} exceeds ${max} characters`);
  checkDisplayText(value, `level ${level}: ${key}`);
  return value;
}

/** Post choice.text and retain those exact bytes for the administrator's selection. */
export function hubPolicyChoices(levels: unknown, locale: Locale): HubPolicyChoice[] {
  if (!Array.isArray(levels) || levels.length !== 2) throw Error("levels: supply exactly two levels");
  const words = copy[locale];
  const separator = locale === "zh-TW" ? "：" : ": ";
  function choice(level: 1 | 2 | 3, title: string, example: string, withholds: string): HubPolicyChoice {
    const text = [title, `${words.exampleLabel}${separator}${example}`, `${words.withholdsLabel}${separator}${withholds}`, words.rules].join("\n");
    return { level, title, text };
  }
  return [
    ...([1, 2] as const).map(level => {
      const raw = levels[level - 1];
      if (raw && typeof raw === "object") {
        for (const key of Object.keys(raw)) {
          if (!["title", "example", "withholds"].includes(key)) throw Error(`level ${level}: unknown field ${key}`);
        }
      }
      return choice(level, field(raw, level, "title", 48), field(raw, level, "example", 160), field(raw, level, "withholds", 120));
    }),
    choice(3, words.ask, words.example, words.withholds),
  ];
}

export function hubPolicyFallback(locale: Locale): HubPolicyChoice[] {
  const levels = locale === "zh-TW" ? [
    {title:"只談已公開的內容", example:"提供已發布的使用說明。", withholds:"內部資料和未發布的內容。"},
    {title:"只回答工作進度", example:"說明工作是否已完成。", withholds:"工作細節和未公開的資料。"},
  ] : [
    {title:"Discuss published information only", example:"Point to a published guide.", withholds:"Internal or unpublished material."},
    {title:"Give progress updates only", example:"Say whether the work is complete.", withholds:"Work details and unpublished material."},
  ];
  return hubPolicyChoices(levels, locale);
}

export function prepareHubPolicyOffer(args: Record<string, unknown>, locale: Locale) {
  for (const key of Object.keys(args)) {
    if (!["message", "recommended", "levels"].includes(key)) throw Error(`${key}: unknown field`);
  }
  const choices = hubPolicyChoices(args.levels, locale);
  const recommended = args.recommended ?? 2;
  if (recommended !== 1 && recommended !== 2 && recommended !== 3) throw Error("recommended: choose 1, 2 or 3");
  if (args.message !== undefined && (typeof args.message !== "string" || args.message.length > 240)) throw Error("message: expected up to 240 characters");
  if (typeof args.message === "string") checkDisplayText(args.message, "message");
  return { choices, recommended, message: typeof args.message === "string" ? args.message : "" };
}
