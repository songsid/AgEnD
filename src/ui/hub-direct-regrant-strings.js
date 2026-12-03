import { register, t } from "/assets/app-i18n.js";

// A retained Hub tab can load either new renderer with its original chat dictionary.
register("hubDirectRegrant", {
  en: { reopened: "Reopened", ended: "Not answered: access ended before a reply" },
  "zh-TW": { reopened: "已重新開放", ended: "沒有回答：提問權限在回答前結束" },
});
export const regrantText = key => t(`hubDirectRegrant.${key}`);
