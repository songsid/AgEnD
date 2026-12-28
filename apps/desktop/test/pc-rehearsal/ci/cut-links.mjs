// S-602, for the checks on GitHub's Windows machine: nothing of a sign-in link but its host and path is ever printed
// or kept. Every script of these checks passes each line through here BEFORE it prints or stores it.
//
//   node cut-links.mjs --self-test

/** Every web address in a text, cut after its path. Its query and fragment are replaced by their length. */
export function cutLinks(text) {
  return String(text).replace(/([a-z][a-z0-9+.-]*:\/\/[^\s?#"'<>]*)([?#][^\s"'<>]*)?/gi, (_whole, upTo, rest) => (rest === undefined ? upTo : `${upTo}?[cut: ${rest.length - 1} characters]`));
}

/** Of one line that is a link and nothing else: where it points and how long it is. Never the link itself. */
export function linkShape(line) {
  const text = String(line).trim();
  let parsed = null;
  try { parsed = new URL(text); } catch { /* not an address */ }
  return {
    length: text.length,
    unbroken: /^[\x21-\x7e]+$/.test(text),
    host: parsed ? parsed.hostname : "",
    path: parsed ? parsed.pathname : "",
    queryParts: parsed ? [...parsed.searchParams.keys()].length : 0,
    claudeOwn: parsed !== null && parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.port && ["claude.com", "claude.ai"].includes(parsed.hostname),
  };
}

/**
 * A line of a program's own words, for the log. Addresses are cut first. If what is left still looks like a piece of
 * an address or of a secret (a word with `=`, `&` or `%` in it, or one longer than 40 characters), the line is not
 * shown: only its form is, with every letter as `a` and every digit as `9`. A link broken over two lines is the
 * case this is for: its second half begins with no `https://`, so cutting addresses alone would let it through.
 */
export function safeText(line) {
  const cut = cutLinks(line);
  const words = cut.replace(/\?\[cut: \d+ characters\]/g, "").split(/\s+/).filter(Boolean);
  if (words.every(word => word.length <= 40 && !/[=&%]/.test(word))) return cut;
  return `[not shown, its form: ${cut.replace(/\?\[cut: \d+ characters\]/g, "?").replace(/[A-Za-z]/g, "a").replace(/[0-9]/g, "9").slice(0, 200)}]`;
}

/** True when a text that is about to be kept still holds a piece of a sign-in link's query. */
export function holdsLinkQuery(text) {
  return /code_challenge|client_id=|redirect_uri=|response_type=|[?&](?:state|code|scope)=/i.test(String(text));
}

if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("/cut-links.mjs") && process.argv[2] === "--self-test") {
  const link = "https://claude.ai/oauth/authorize?code=true&client_id=abc-123&response_type=code&redirect_uri=https%3A%2F%2Fexample.org%2Fcb&scope=a+b&code_challenge=Zz9_Zz9&state=Qq7";
  const shape = linkShape(link);
  const checks = [
    cutLinks(link) === `https://claude.ai/oauth/authorize?[cut: ${link.length - "https://claude.ai/oauth/authorize".length - 1} characters]`,
    cutLinks(`If the browser didn't open, visit: ${link}`) === `If the browser didn't open, visit: ${cutLinks(link)}`,
    cutLinks(`a ${link} b ${link}#frag`).split("[cut: ").length === 3 && !holdsLinkQuery(cutLinks(`a ${link} b ${link}#frag`)),
    cutLinks("https://claude.ai/login") === "https://claude.ai/login",
    cutLinks("no address here: a=b") === "no address here: a=b",
    !holdsLinkQuery(cutLinks(link)) && holdsLinkQuery(link),
    shape.claudeOwn && shape.unbroken && shape.host === "claude.ai" && shape.path === "/oauth/authorize" && shape.length === link.length && shape.queryParts === 7,
    !linkShape("https://claude.ai.example.org/x?a=b").claudeOwn && !linkShape("https://user@claude.ai/x").claudeOwn && !linkShape("http://claude.ai/x").claudeOwn,
    !linkShape("https://claude.ai/oauth/authorize?a=b c").unbroken,
    safeText("Opening browser to sign in\u2026") === "Opening browser to sign in\u2026",
    safeText(`visit: ${link}`) === `visit: ${cutLinks(link)}`,
    safeText("d&state=Qq7").startsWith("[not shown") && !safeText("d&state=Qq7").includes("Qq7"),
    safeText("Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9").startsWith("[not shown") && !safeText("Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9").includes("Zz9"),
    safeText("Paste code here if prompted > ") === "Paste code here if prompted > ",
  ];
  console.log(checks.every(Boolean) ? "self-test passed" : `self-test FAILED: ${checks.map((ok, at) => (ok ? "" : at)).filter(String).join(",")}`);
  process.exit(checks.every(Boolean) ? 0 : 1);
}
