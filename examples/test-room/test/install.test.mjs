// Installer regressions use a fake CLI and fetch: no sign-in codes or live scenes are used.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { buildRoom } from "../build.mjs";
import { install, runInstall, SCENE_NAME, signIn } from "../tools/install.mjs";

vi.mock("node:child_process", () => ({ execFileSync: vi.fn() }));

const values = { origin: "http://127.0.0.1:19280", cli: "agend" };
const reply = (body, status = 200, headers) => new Response(JSON.stringify(body), { status, headers });
const login = () => reply({}, 200, { "set-cookie": "session=fake; HttpOnly; Path=/" });
let fetchMock;
let errors;

beforeEach(() => {
  vi.mocked(execFileSync).mockReset().mockReturnValue("code: fake-code");
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

test.each([
  "http://remote.example:19280", "https://127.0.0.1.remote.example", "http://localhost.remote.example",
  "http://192.168.1.1", "http://0.0.0.0", "http://[::2]", "ftp://localhost", "file:///tmp/room", "not a URL",
])("refuses %s before asking the CLI for a code", async (origin) => {
  await expect(signIn({ ...values, origin })).rejects.toThrow();
  expect(execFileSync).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});

test.each(["http://127.0.0.1:19280", "https://localhost:19280", "http://[::1]:19280"])(
  "uses the normalized origin for login, API calls and logout: %s", async (origin) => {
    fetchMock.mockResolvedValueOnce(login()).mockResolvedValueOnce(reply({ csrf: "fake-csrf" }))
      .mockResolvedValueOnce(reply({ scenes: [] })).mockResolvedValueOnce(reply({}));
    const { api, signOut } = await signIn({ origin: `${origin}/a/path/?query=1#fragment`, cli: "node dist/cli.js" });
    await api("/ui/scenes");
    await signOut();
    expect(execFileSync.mock.calls[0].slice(0, 2)).toEqual(["node", ["dist/cli.js", "web", "--code"]]);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `${origin}/auth/login`, `${origin}/auth/session`, `${origin}/ui/scenes`, `${origin}/auth/logout`,
    ]);
    for (const [, options] of fetchMock.mock.calls) expect(options.redirect).toBe("error");
    for (const i of [0, 2, 3]) expect(fetchMock.mock.calls[i][1].headers.origin).toBe(origin);
    expect(fetchMock.mock.calls[3][1].headers).toMatchObject({ cookie: "session=fake", "x-agend-csrf": "fake-csrf" });
  },
);

test("a refused login does not attempt logout", async () => {
  fetchMock.mockResolvedValueOnce(reply({}, 403));
  await expect(signIn(values)).rejects.toThrow("sign-in refused: 403");
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test.each(["http", "json", "network", "missing csrf"])("attempts logout with the cookie after a session %s failure", async (failure) => {
  fetchMock.mockResolvedValueOnce(login());
  if (failure === "http") fetchMock.mockResolvedValueOnce(reply({}, 503));
  if (failure === "json") fetchMock.mockResolvedValueOnce(new Response("invalid JSON"));
  if (failure === "network") fetchMock.mockRejectedValueOnce(new Error("session unavailable"));
  if (failure === "missing csrf") fetchMock.mockResolvedValueOnce(reply({}));
  fetchMock.mockResolvedValueOnce(reply({}, 403));
  await expect(signIn(values)).rejects.toThrow();
  expect(fetchMock.mock.calls[2]).toEqual([`${values.origin}/auth/logout`, expect.objectContaining({
    method: "POST", headers: { origin: values.origin, cookie: "session=fake" },
  })]);
  expect(errors.mock.calls.flat().join("\n")).toMatch(/could not sign out.*may still be signed in and will expire/);
  expect(errors.mock.calls.flat().join("\n")).toContain("could not read the CSRF token");
});

test("session read errors remain primary even if logout throws", async () => {
  const primary = new Error("session unavailable");
  fetchMock.mockResolvedValueOnce(login()).mockRejectedValueOnce(primary).mockRejectedValueOnce(new Error("network"));
  await expect(signIn(values)).rejects.toBe(primary);
  expect(errors).toHaveBeenCalledWith(expect.stringContaining("could not sign out"));
});

test("an unreadable session warns about expiry even if the logout request succeeds", async () => {
  fetchMock.mockResolvedValueOnce(login()).mockResolvedValueOnce(new Response("invalid JSON")).mockResolvedValueOnce(reply({}));
  await expect(signIn(values)).rejects.toThrow();
  expect(errors).toHaveBeenCalledWith(expect.stringContaining("may still be signed in and will expire"));
});

test.each(["success", "http", "network"])("an installed scene checks the logout result: %s", async (logout) => {
  fetchMock.mockResolvedValueOnce(login()).mockResolvedValueOnce(reply({ csrf: "fake-csrf" }))
    .mockResolvedValueOnce(reply({ scenes: [] })).mockResolvedValueOnce(reply({ id: "new" }))
    .mockResolvedValueOnce(reply({}));
  if (logout === "network") fetchMock.mockRejectedValueOnce(new Error("network"));
  else fetchMock.mockResolvedValueOnce(reply({}, logout === "http" ? 403 : 200));
  const run = runInstall(values);
  if (logout === "success") await expect(run).resolves.toEqual({ id: "new", replaced: false, others: [] });
  else await expect(run).rejects.toThrow("could not sign out");
  expect(fetchMock.mock.calls.at(-1)[0]).toBe(`${values.origin}/auth/logout`);
});

test.each(["list", "upload", "settings"])("keeps the %s error primary when logout also fails", async (stage) => {
  const primary = new Error(`${stage} failed`);
  fetchMock.mockResolvedValueOnce(login()).mockResolvedValueOnce(reply({ csrf: "fake-csrf" }));
  if (stage !== "list") fetchMock.mockResolvedValueOnce(reply({ scenes: [] }));
  if (stage === "settings") fetchMock.mockResolvedValueOnce(reply({ id: "new" }));
  fetchMock.mockRejectedValueOnce(primary).mockResolvedValueOnce(reply({}, 500));
  await expect(runInstall(values)).rejects.toBe(primary);
  expect(fetchMock.mock.calls.at(-1)[0]).toBe(`${values.origin}/auth/logout`);
  expect(errors).toHaveBeenCalledWith(expect.stringContaining("could not sign out"));
});

test("signs out after an install failure even when logout succeeds", async () => {
  fetchMock.mockResolvedValueOnce(login()).mockResolvedValueOnce(reply({ csrf: "fake-csrf" }))
    .mockResolvedValueOnce(reply({ error: "scene list failed" }, 500)).mockResolvedValueOnce(reply({}));
  await expect(runInstall(values)).rejects.toThrow("GET /ui/scenes: 500");
  expect(fetchMock.mock.calls.at(-1)[0]).toBe(`${values.origin}/auth/logout`);
  expect(errors).not.toHaveBeenCalled();
});

test("new scenes include the ownership marker and leave other scenes alone", async () => {
  const api = vi.fn().mockResolvedValueOnce({ scenes: [{ id: "other", name: "Other" }] })
    .mockResolvedValueOnce({ id: "new" }).mockResolvedValueOnce({});
  await expect(install(api)).resolves.toEqual({ id: "new", replaced: false, others: ["other"] });
  expect(api.mock.calls[1]).toEqual(["/ui/scenes", "POST", expect.objectContaining({ name: SCENE_NAME })]);
  expect(api.mock.calls[1][2]).not.toHaveProperty("id");
  expect(api.mock.calls[1][2].html).toContain('<meta name="agend-example" content="test-room">');
  expect(api.mock.calls[2]).toEqual(["/ui/scenes/new/settings", "PUT", buildRoom().settings]);
});

test("reads the existing HTML before replacing a marked scene", async () => {
  const api = vi.fn().mockResolvedValueOnce({ scenes: [{ id: "owned", name: SCENE_NAME }, { id: "other", name: "Other" }] })
    .mockResolvedValueOnce({ html: buildRoom().html }).mockResolvedValueOnce({ scene: { id: "owned" } }).mockResolvedValueOnce({});
  await expect(install(api)).resolves.toEqual({ id: "owned", replaced: true, others: ["other"] });
  expect(api.mock.calls[1]).toEqual(["/ui/scenes/owned"]);
  expect(api.mock.calls[2]).toEqual(["/ui/scenes", "POST", expect.objectContaining({ id: "owned" })]);
});

test.each(["<html>A handmade scene</html>", '<meta name="agend-example" content="other">', undefined])(
  "refuses an unmarked same-name scene without any writes: %s", async (html) => {
    const api = vi.fn().mockResolvedValueOnce({ scenes: [{ id: "personal", name: SCENE_NAME }] }).mockResolvedValueOnce({ html });
    await expect(install(api)).rejects.toThrow(/already exists and was not made by this script; rename or delete it first/);
    expect(api.mock.calls).toEqual([["/ui/scenes"], ["/ui/scenes/personal"]]);
  },
);

test("refuses duplicate names without reading or replacing either scene", async () => {
  const api = vi.fn().mockResolvedValue({ scenes: [{ id: "a", name: SCENE_NAME }, { id: "b", name: SCENE_NAME }] });
  await expect(install(api)).rejects.toThrow("more than one scene");
  expect(api).toHaveBeenCalledTimes(1);
});

test("an unreadable existing scene is not replaced", async () => {
  const api = vi.fn().mockResolvedValueOnce({ scenes: [{ id: "a", name: SCENE_NAME }] }).mockRejectedValueOnce(new Error("read failed"));
  await expect(install(api)).rejects.toThrow("read failed");
  expect(api).toHaveBeenCalledTimes(2);
});
