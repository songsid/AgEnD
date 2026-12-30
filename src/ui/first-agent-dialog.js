/**
 * M-5771: Short first-agent creation dialog.
 *
 * Uses the shared native <Dialog>, .form, .field and .s-row primitives. On an empty fleet, it
 * prefills "general", sends `first_general: true` (web admin only, never exposed to MCP), and
 * navigates straight into the new agent's chat once created. "More settings" hands off to the
 * full CreateInstanceDialog.
 */
import { html, useEffect, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { useLease } from "/assets/app-ctx.js";
import { navigate, navStore } from "/assets/app-nav.js";
import { chatPath } from "/assets/app-route.js";
import { closeDialog, requestNewInstance, showDialog } from "/assets/app-shell.js";
import { Dialog } from "/assets/ui-dialog.js";
import { toast } from "/assets/ui-toast.js";
import { cliLabel } from "./cli-picker.js";
import { confirmedWrite, selfConfirmed } from "./settings-confirm.js";

register("firstAgent", {
  en: {
    title: "Create your first agent",
    leadGeneral: "Pick a name to get started. It becomes General — your main agent that coordinates work for other agents later.",
    lead: "Pick a name to get started. You can change its tool, folder, and other settings later.",
    name: "Name",
    namePlaceholder: "general",
    purpose: "What should it help with? (optional)",
    purposePlaceholder: "e.g. Help me organize my daily work",
    defaultsLine: "{0} · Runs on the AgEnD computer",
    defaultTool: "Default AI tool",
    workspaceNote: "AgEnD creates its own workspace folder.",
    moreSettings: "More settings",
    cancel: "Cancel",
    create: "Create",
    creating: "Creating…",
    nameRequired: "Please enter a name for the agent.",
    created: "Agent created.",
    failed: "Could not create the agent.",
  },
  "zh-TW": {
    title: "建立第一個 Agent",
    leadGeneral: "取一個名稱就能開始。它會是 General：你直接跟它對話，之後新增的 Agent 由它分派工作。",
    lead: "取一個名稱就能開始。工具、資料夾和其他設定之後都可以更改。",
    name: "名稱",
    namePlaceholder: "general",
    purpose: "你想請它做什麼？（選填）",
    purposePlaceholder: "例如：幫我整理每天的工作",
    defaultsLine: "{0} · 在 AgEnD 電腦上執行",
    defaultTool: "預設 AI 工具",
    workspaceNote: "AgEnD 會為它建立自己的資料夾。",
    moreSettings: "更多設定",
    cancel: "取消",
    create: "建立",
    creating: "建立中…",
    nameRequired: "請輸入 Agent 名稱。",
    created: "已建立 Agent。",
    failed: "無法建立 Agent。",
  },
});

const tf = (key, ...args) => t(`firstAgent.${key}`, ...args);

/** Open the short first-agent dialog in the shell's dialog host. */
export function openFirstAgentDialog(props = {}) {
  showDialog(FirstAgentDialog, props);
}

export function FirstAgentDialog({
  onClose,
  defaultBackend = "",
  defaultBackendLabel = "",
  isEmptyFleet = true,
  onMoreSettings = null,
  onCreated = null,
}) {
  const close = onClose || closeDialog;
  const lease = useLease("first-agent");
  const [name, setName] = useState(isEmptyFleet ? "general" : "");
  const [purpose, setPurpose] = useState("");
  const [backend, setBackend] = useState(defaultBackend);
  const [backendName, setBackendName] = useState(defaultBackendLabel || (defaultBackend ? cliLabel(defaultBackend) : ""));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (defaultBackendLabel) return undefined;
    let active = true;
    (async () => {
      try {
        const res = await lease.fetch("/ui/backends", { cache: "no-store" });
        if (!active || !lease.current() || !res.ok) return;
        const data = await res.json();
        const list = Array.isArray(data?.backends) ? data.backends : [];
        const picked = (defaultBackend && list.find((b) => b.name === defaultBackend))
          || (typeof data?.defaultBackend === "string" && list.find((b) => b.name === data.defaultBackend))
          || list.find((b) => b.installed && !b.deprecated)
          || list.find((b) => b.installed);
        const id = picked?.name || (typeof data?.defaultBackend === "string" ? data.defaultBackend : "");
        if (id) {
          setBackend((cur) => cur || id);
          setBackendName(cliLabel(id));
        }
      } catch { /* keep fallback label */ }
    })();
    return () => { active = false; };
  }, [defaultBackend, defaultBackendLabel, lease]);

  const openMore = () => {
    close();
    if (typeof onMoreSettings === "function") onMoreSettings();
    else requestNewInstance();
  };

  const go = async () => {
    if (busy) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      toast(tf("nameRequired"), false);
      return;
    }
    const trimmedPurpose = purpose.trim();
    const body = {
      topic_name: trimmedName,
      ...(trimmedPurpose ? { description: trimmedPurpose } : {}),
      ...(backend ? { backend } : {}),
      ...(isEmptyFleet ? { first_general: true } : {}),
    };
    setBusy(true);
    let result;
    let handedOver = false;
    try {
      const res = await confirmedWrite("/ui/instances", {
        method: "POST",
        body,
        label: tf("title"),
        onPending: (_id, view) => {
          handedOver = true;
          toast(t(selfConfirmed(view) ? "app.pendingSelfSent" : "app.pendingSent"));
          if (lease.current()) {
            setBusy(false);
            close();
          }
        },
      });
      result = res.ok ? res.body || {} : { error: (res.body && res.body.error) || `HTTP ${res.status}` };
    } catch (err) {
      result = { error: err && err.message ? err.message : tf("failed") };
    }
    if (result.error) {
      toast(result.error, false);
      if (!handedOver && lease.current()) setBusy(false);
      return;
    }
    const createdName = typeof result.name === "string" && result.name ? result.name : trimmedName;
    toast(tf("created"));
    if (typeof onCreated === "function") onCreated(result);
    if (!handedOver && lease.current()) {
      setBusy(false);
      close();
      navigate(chatPath(createdName));
    } else if (handedOver && !navStore.get().route?.instance) {
      navigate(chatPath(createdName));
    }
  };

  const toolLabel = backendName || tf("defaultTool");
  const actions = html`<button type="button" class="btn" disabled=${busy} onClick=${close}>${tf("cancel")}</button>
    <button type="button" class="btn btn-primary" disabled=${busy || !name.trim()} onClick=${go}>${busy ? tf("creating") : tf("create")}</button>`;

  return html`<${Dialog} title=${tf("title")} onClose=${close} busy=${busy} actions=${actions}>
    <p class="note">${tf(isEmptyFleet ? "leadGeneral" : "lead")}</p>
    <form class="form" onSubmit=${(e) => { e.preventDefault(); void go(); }}>
      <fieldset class="form" disabled=${busy}>
        <label class="field">
          <span>${tf("name")}</span>
          <input type="text" value=${name} placeholder=${tf("namePlaceholder")} autocomplete="off"
            onInput=${(e) => setName(e.target.value)} />
        </label>
        <label class="field">
          <span>${tf("purpose")}</span>
          <input type="text" value=${purpose} placeholder=${tf("purposePlaceholder")}
            onInput=${(e) => setPurpose(e.target.value)} />
        </label>
        <div class="s-row first-agent-defaults">
          <div class="first-agent-defaults-text">
            <strong>${tf("defaultsLine", toolLabel)}</strong>
            <p class="note">${tf("workspaceNote")}</p>
          </div>
          <button type="button" class="btn btn-sm" disabled=${busy} onClick=${openMore}>${tf("moreSettings")}</button>
        </div>
      </fieldset>
    </form>
  </${Dialog}>`;
}
