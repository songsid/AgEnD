// Uploads the built room to a running AgEnD as a Test Room scene and sets the owner settings it needs. Only the scene
// named "Test Room example" is created or replaced; no other scene is touched. No browser is needed: the script signs
// in with a one-time code from `agend web --code`, the same as the sign-in page, and signs out when it is done.
// Run: node tools/install.mjs [--origin http://127.0.0.1:19280] [--cli agend]
//   AGEND_HOME selects the fleet, as for any agend command. --cli may also be `node <repo>/dist/cli.js`.
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { buildRoom } from "../build.mjs";

export const SCENE_NAME = "Test Room example";

/** A signed-in session for the web API: api(path, method, body), and signOut(). */
export async function signIn({ origin, cli }) {
  const [command, ...args] = cli.split(" ").filter(Boolean);
  const printed = execFileSync(command, [...args, "web", "--code"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 });
  const code = printed.match(/code:\s*([a-z0-9]+-[a-z0-9]+)/i)?.[1];
  if (!code) throw new Error("`agend web --code` printed no sign-in code. Is the fleet running, and is AGEND_HOME the right one?");
  const login = await fetch(`${origin}/auth/login`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ code }) });
  if (!login.ok) throw new Error(`sign-in refused: ${login.status} ${await login.text()}`);
  const cookie = login.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const session = await fetch(`${origin}/auth/session`, { headers: { cookie } });
  if (!session.ok) throw new Error(`no session after sign-in: ${session.status}`);
  const { csrf } = await session.json();
  const headers = { origin, cookie, "x-agend-csrf": csrf };
  const api = async (path, method = "GET", data) => {
    // A fleet that has just started answers 503 fleet_starting until its startup finishes: wait for it, up to a minute.
    for (let tries = 0; ; tries++) {
      const response = await fetch(origin + path, {
        method, headers: data === undefined ? headers : { ...headers, "content-type": "application/json" },
        body: data === undefined ? undefined : JSON.stringify(data),
      });
      const body = await response.json().catch(() => ({}));
      if (response.status === 503 && body.code === "fleet_starting" && tries < 30) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        continue;
      }
      if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(body).slice(0, 200)}`);
      return body;
    }
  };
  const signOut = async () => (await fetch(`${origin}/auth/logout`, { method: "POST", headers })).status;
  return { api, signOut };
}

export async function install(api) {
  const { html, manifest, settings } = buildRoom();
  const list = await api("/ui/scenes");
  const same = list.scenes.filter((s) => s.name === SCENE_NAME);
  if (same.length > 1) throw new Error(`more than one scene is named ${SCENE_NAME}`);
  const saved = await api("/ui/scenes", "POST", { ...(same[0] ? { id: same[0].id } : {}), name: SCENE_NAME, html, manifest });
  const id = saved.id ?? saved.scene?.id ?? (await api("/ui/scenes")).scenes.find((s) => s.name === SCENE_NAME)?.id;
  if (!id) throw new Error("uploaded, but the scene id was not found");
  await api(`/ui/scenes/${id}/settings`, "PUT", settings);
  return { id, replaced: Boolean(same[0]), others: list.scenes.filter((s) => s.name !== SCENE_NAME).map((s) => s.id) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { values } = parseArgs({ options: {
    origin: { type: "string", default: "http://127.0.0.1:19280" },
    cli: { type: "string", default: "agend" },
  } });
  const { api, signOut } = await signIn(values);
  try {
    const result = await install(api);
    console.log(`${result.replaced ? "replaced" : "created"} scene ${result.id} "${SCENE_NAME}" (other scenes left as they were: ${result.others.join(", ") || "none"})`);
  } finally { await signOut(); }
}
