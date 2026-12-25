// M-4320 (#5053): the Personal assistant card's entries in Settings search
// (settings-registry.js). A file with no imports of its own, so the registry
// can read them while settings-muse-door.js is still loading.
export const assistantNames = ["Muse", "Grok Bot", "Dot", "Claude Duet"];

export const MUSE_DOOR_SETTINGS = [
  { id: "muse.access", section: "access", card: "muse", target: "#museDoor",
    label: { en: "Personal assistant", "zh-TW": "個人助理" },
    words: { en: [...assistantNames, "custom connector", "token", "assistant"], "zh-TW": [...assistantNames, "自訂連接器", "權杖", "助理"] } },
  { id: "muse.token", section: "access", card: "muse", target: "#museDoor",
    label: { en: "Create token", "zh-TW": "建立權杖" },
    words: { en: ["token", "create", "revoke"], "zh-TW": ["權杖", "建立", "撤銷"] } },
];
