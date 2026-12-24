/**
 * M-5341: the password glued to -p after a MySQL / MariaDB client is masked however the command is written, a -p that is
 * another command's own option is not, and the work grows with the length of the text only. The passwords are made up.
 */
import { describe, expect, it } from "vitest";
import { maskAsBefore } from "./helpers/mysql-password-mask-5731.js";
import { inputOf, maskSecrets, type LogStep } from "../src/log-steps.js";
import { maskMysqlPasswords as mask } from "../src/mysql-password-mask.js";

const R = "-p[REDACTED]";

describe("M-5341: the MySQL password mask", () => {
  it("masks a value that crosses or follows character 2,000 of its line, whole", () => {
    for (const before of [1985, 1995, 2000, 2600]) {
      const head = `mysql -u root ${"x".repeat(before - 16)} `;
      expect(mask(`${head}-pMadeUpPw-0123456789-tail shop`)).toBe(`${head}${R} shop`);
      expect(mask(`${head}-p'made up pw with spaces' shop`)).toBe(`${head}${R} shop`);
    }
  });

  it("follows a command onto its next lines (sh, PowerShell, cmd), and not past its end", () => {
    for (const next of ["\\\n", "\\\r\n", "`\n", "^\r\n"]) expect(mask(`mysql -u root ${next}  -pMadeUp1 shop`), JSON.stringify(next)).toBe(`mysql -u root ${next}  ${R} shop`);
    expect(mask("mysql -u root -pMade\\\nUp1 shop")).toBe(`mysql -u root ${R} shop`);
    expect(mask("mysql -u root \\ -pMadeUp1 shop")).toBe(`mysql -u root \\ ${R} shop`);   // the lines already joined into one
    for (const next of ["\\\n", "\\ ", "\\\n  "]) expect(mask(`ssh db "mysql -u root ${next}-pMadeUp1 shop"`), JSON.stringify(next)).toBe(`ssh db "mysql -u root ${next}${R} shop"`);
    const two = "mysql -u root shop\nmkdir -pv build"; expect(mask(two)).toBe(two);
    expect(mask("mysql -u root -p'never closed\nls -la")).toBe(`mysql -u root ${R}\nls -la`);
  });

  it("masks a quoted value whole when the command is inside JSON text", () => {
    for (const command of [`mysql -u root -p"made up pw" shop`, `mysql -u root -p"a\\"b c" shop`, "mysql -u root -p'made up pw' shop", "mysql -u root \\\n -pMadeUp1 shop", "cd /srv\nmysql -u root -pMadeUp1 shop"]) {
      const json = JSON.stringify({ command, description: "Open the shop" }), shown = mask(json);
      expect(shown, command).toContain(`${R} shop"`);
      expect(JSON.parse(shown), command).toEqual({ command: command.replace(/-p.* shop$/s, `${R} shop`), description: "Open the shop" });
    }
    expect(mask('["mysql","-u","root","-pMadeUp1","shop"]')).toBe(`["mysql","-u","root","${R}","shop"]`);
    expect(mask('["mysql", "-uroot", "-pmade up", "shop"]')).toBe(`["mysql", "-uroot", "${R}", "shop"]`);
  });

  /** What a command can be in, and how that escapes it. */
  const LAYERS: Record<string, (command: string) => string> = {
    "sh -c '…'": c => `sh -c '${c.replaceAll("'", "'\\''")}' && ls`, "'…' with \"'\"": c => `sh -c '${c.replaceAll("'", `'"'"'`)}' && ls`,
    'ssh "…"': c => `ssh db "${c.replace(/[\\"$`]/g, "\\$&")}" && ls`, "JSON": c => JSON.stringify({ command: c, description: "Don't stop" }), "a piece of JSON": c => `and": "x", \\"command\\": ${JSON.stringify(JSON.stringify(c)).slice(1, -1)}, \\"n\\": 1`,
  };
  const nested = Object.entries(LAYERS).flatMap(([a, f]) => [[a, f] as const, ...Object.entries(LAYERS).filter(([b]) => b !== "a piece of JSON").map(([b, g]) => [`${b} in ${a}`, (c: string) => f(g(c))] as const)]);
  it.each(nested)("only the password is hidden when the command is in %s", (_name, wrap) => {
    for (const value of ["MadeUp1", "'made up'", '"made up"', '"a\\"b c"', "'it'\\''s made up'", "made\\ up", '$(echo "made up")', "$'made\\' up'", '"made;up"', '"made\'up x"'])
      for (const [before, after] of [["mysql -u root ", " shop"], ["docker exec db mysql -e 'use a; b' ", ""], ["cd /srv\nmysql -u root \\\n  ", " > a.sql"], ["mysql -u root \\\n", "; echo 'x y'"]] as const)
        expect(mask(wrap(`${before}-p${value}${after}`)), `${before}-p${value}${after}`).toBe(wrap(`${before}${R}${after}`));
    for (const [open, close] of [["'", "'"], ['"', '"']]) expect(mask(wrap(`mysql -u root ${open}-pmade up${close} shop`))).toBe(wrap(`mysql -u root ${open}${R}${close} shop`));
    for (const plain of ["mysql -u root -p shop", "mysql -u root -p", "mysql shop; mkdir -pv x", "find /etc/mysql -print"]) expect(mask(wrap(plain)), plain).toBe(wrap(plain));
  });

  /** How often the made-up secret can be read. */
  const shown = (s: string) => s.split("sEcReT1").length - 1;
  it.each([
    `"; 'mysql.exe -psEcReT1find' &&-p\`echo sEcReT1\`   = \` |`, `find mysql \\" -psEcReT1 -print"  ' \\"-p$(echo sEcReT1) `,
    `$(mysql " = )  -u root -pthread\\" -p"sEcReT1 sEcReT1"-psEcReT1`, `/usr/bin/mysql \\"-print -pthread -p"sEcReT1 sEcReT1" -p\\"sEcReT1 sEcReT1\\"" `,
    `-print 'mysql -print' ) -u root/usr/bin/mysql-p$(echo sEcReT1) ls -p"sEcReT1 sEcReT1" `, `/usr/bin/mysql  bash -c $( -psEcReT1\\"-p"sEcReT1 sEcReT1";  | -p'sEcReT1 sEcReT1' \\" -pthread   \\" `,
    ` mysqldump -psEcReT1 \\ -p\\"' = ; -p\\"sEcReT1 sEcReT1\\" , `, `mysql \\"-pthread     , -p"sEcReT1 sEcReT1" find -p\\"sEcReT1 sEcReT1\\" mysql.exe`,
    ";\n &&  ls -p \"  mysql -p\" -print find-psEcReT1\\ sEcReT1 -e 'a;b' ",
    " /usr/bin/mysql \\\" -print\\\"\"-psEcReT1 sEcReT1\"shop   -p\"sEcReT1 sEcReT1\"",
    "mysql.exe \" docker run -psEcReT1\" \\ -p\\\"sEcReT1 sEcReT1\\\"`-p`echo sEcReT1`\\ mysql ",
    "` -p`echo sEcReT1`  -psEcReT1 -p`echo sEcReT1`   /usr/bin/mysql  \\\" mysql -psEcReT1\\ sEcReT1\\\"\"-psEcReT1 sEcReT1\"   ",
    " mysql \"ls -psEcReT1\\ sEcReT1(shop\\\"') -p\"sEcReT1 sEcReT1\"   ",
    "  && \\\" /usr/bin/mysql -p\\\"don't ls-p\"sEcReT1 sEcReT1\" -pthread \n \\\n ",
    "-p`echo sEcReT1` -u root-e 'a;b' \" -pthread ' mysql.exebash -c -pthread' \"-psEcReT1 sEcReT1\" \\\n-u root ",
    "\\\" -pthread mysql.exe -psEcReT1\\ sEcReT1-p'sEcReT1 sEcReT1'\\\"-p\"sEcReT1 sEcReT1\" -print  don't ",
    "  ;  ) ) , \"mysql.exe   -p'sEcReT1 sEcReT1'\" -p`echo sEcReT1`don't-p`echo sEcReT1` -p'sEcReT1 sEcReT1'shop ",
    "mysql \\\" -p\\\"don't -p\\\"sEcReT1 sEcReT1\\\"; ls'   -p\\\"sEcReT1 sEcReT1\\\" ",
    "  \" mysql -p'sEcReT1 sEcReT1' -p'sEcReT1 sEcReT1'\\\"-p\"sEcReT1 sEcReT1\" \\\" \\\"  \"",
  ])("hides all that #5731 hid when the quotes don't add up: %s", line => { expect(shown(mask(line))).toBeLessThanOrEqual(shown(maskAsBefore(line))); });
  it.each([
    // White space a shell doesn't split at is part of the value.
    ["mysql -u root -pab\u00a0sEcReT1 shop", "mysql -u root -p[REDACTED] shop"], ["mysql -u root -pab\fsEcReT1 shop", "mysql -u root -p[REDACTED] shop"],
    ["mysql -u root -pab\vsEcReT1 shop", "mysql -u root -p[REDACTED] shop"], ["mysql -u root -pab\u3000sEcReT1 shop", "mysql -u root -p[REDACTED] shop"], [`sh -c "mysql -pab"\u00a0sEcReT1 x`, "sh -c \"mysql -p[REDACTED]"],
    // A word goes on after the closing quote, also with one of , ) ] }. The rest of the line is hidden with it, as in #5731.
    [`sh -c "mysql -u root -pab"}sEcReT1 x`, `sh -c "mysql -u root -p[REDACTED]`], [`sh -c "mysql -u root -pab",sEcReT1 x`, `sh -c "mysql -u root -p[REDACTED]`],
    [`sh -c 'mysql -u root -pab')sEcReT1 x`, `sh -c 'mysql -u root -p[REDACTED]`], [`sh -c "mysql -u root -p",sEcReT1 x`, `sh -c "mysql -u root -p[REDACTED]`], [`sh -c "mysql -u root -pab","sEcReT1" x`, `sh -c "mysql -u root -p[REDACTED]`],
    // Two quotes that close together: the outer one doesn't end the word either.
    [`ssh db "sh -c 'mysql -u root -pab'"sEcReT1 x`, `ssh db "sh -c 'mysql -u root -p[REDACTED]`], [`ssh db 'sh -c "mysql -u root -pab"'sEcReT1 x`, `ssh db 'sh -c "mysql -u root -p[REDACTED]`], [`ssh db "sh -c 'mysql -u root -p'"sEcReT1`, `ssh db "sh -c 'mysql -u root -p[REDACTED]`],
    // Only punctuation: hidden, as before.
    ["mysql -u root -p... shop", "mysql -u root -p[REDACTED] shop"], ["mysql -u root -p), shop", "mysql -u root -p[REDACTED] shop"],
    // A client that is run takes the options after it.
    ["find /b -name x -exec mysql -u root -prune {} +", "find /b -name x -exec mysql -u root -p[REDACTED] {} +"], ["docker run --rm mysql mysql -u root -p8080:80", "docker run --rm mysql mysql -u root -p[REDACTED]"],
    ["docker run --name db mysql:8 -p8080:80", "docker run --name db mysql:8 -p[REDACTED]"],
  ])("a value goes on to where a shell ends it: %j", (line, masked) => { expect(mask(line)).toBe(masked); expect(shown(maskAsBefore(line))).toBe(0); });
  it.each([
    "ls $(mysql -u root -pabc -Ne 'select dir from t')", `mkdir "$(mysql -u root -pab -Ne 'select name from t')"`, "cp dump.sql `mysql -u root -pabc -Ne 'select dir from t'`", "tar xf dump.tar --to-command='mysql -u root -pabc shop'",
    `rsync -a -e "mysql -u root -pab" x y`, "tar xf dump.tar --to-command='sudo mysql -u root -pabc shop'", "mysql -u root -D find -prune", "mysql -u root -D gcc -pthread", `find "$(mysql -u root -prune -Ne 'select dir from t')" -name x`,
    "find . -name x -exec mysql -prune {} +", "docker run --rm mysql mysql -p80:80", "mysql -u root -D docker run -p80:80", `docker run -e "X=$(mysql -p80:80)" x`, `"mysql" -u root -D find -prune`,
    "find . -name x -exec env 'A=b c' mysql -prune {} +", `"mysql" find -prune`, `/opt/${"x".repeat(220)}/mysql ls -pabc`,
    "mysql -h $(ls /etc/hosts.d) -u root -pab", "mysql --defaults-file=$(ls ~/.my.cnf) -pabc", "mysql -u $(cp a b) -pXy", `mysql -e "select 1" $(ls x) -pab`, "mysql -u root -D $(find . -name db) -prune shop",
    "mysql -h $(cc --version) -pthread", "mysql -h $(docker run --rm img) -u root -p12:34", "mysql -h <(ls x) -pab", `ssh db "mysql -h $(ls /etc/hosts.d) -u root -pab"`, `"mysql" -h $(ls x) -pab`, "mysql -h a`ls x` -pab",
    `docker run -e "X=$(mysql \`ls x\` -path )" img`, `mkdir "$(mysqldump -h $(ls $(ls x)) -h "$(ls x)" -pabc )"`, "mysql -h $(date; ls mysql) -pab", "mysql -h $(date\nls mysql) -pab",
    "docker run --entrypoint=mysql img -p80:80", "docker run --entrypoint mysql img -p80:80", `find "$(dirname x)" /etc/mysql -print`,
    "find . -exec env mysql -h $(ls x) $(ls y) -pab {} +", "$(which mysql) -h $(ls x) -pab",
    `tar xf d.tar --to-command='mysql -e '\\''x y'\\'' -pabc '`, `rsync -a -e "mysql -u root" -pab x y`,
    `mkdir "$(ssh db "mysql -path ")"`, `mkdir "$(tar xf d.tar --to-command='mysql -e '\\''x y'\\'' -pabc ')"`, 'mkdir "`ssh db "mysql -path "`"',
  ])("no other command's option is taken for one where a client runs: %s", line => {
    const value = /-p([a-z\d:]+)/i.exec(line)![1]!; expect(maskAsBefore(line)).toContain("-p[REDACTED]"); expect(mask(line)).toContain("-p[REDACTED]"); expect(mask(line)).not.toContain(`-p${value}`);
  });
  it.each([
    // A separator or a new line in an open `$(…)` doesn't end the client's command (M-5481).
    "mysql -h $(date; ls b) -pab", "mysql -h $(ls | head -1) -u root -pab shop", "mysql -h $(a && b || c) -pab", "mysql -h $(date\nls b\nls c) -pab", "mysql <(a | b) -pab", "mysql -h $(a $(b; c); d) -pab", "mysql -h $((1+2)) $(a; b) -pab",
    "$(which mysql | head -1) -u root -pab", "$(command -v mysql || echo x) -pab", "$(which mysql\ntrue) -pab", "$(a $(which mysql; b); c) -pab", "mysql -h a`date; ls` -pab", "a`which mysql; ls` -pab", `mysql -h "$(date; ls b)" -pab`,
    `mysql -h "$(grep "x|y" f)" -pab`, `mysql -h "$(grep "x|y" f )" -pab`, `mysql -h "$(grep "x|y" " )" -pab`, `x "$(which "mysql|y" f)" -pab`, `ssh db "mysql -h $(ls | head -1) -pab"`, `ssh db "mysql -h \\$(ls | head -1) -pab"`, `sh -c 'mysql -h $(ls | head -1) -pab'`,
    `{"command":"mysql -h $(date\\nls b) -pab","n":1}`, "mysql -h $(case $x in a) ls;; b) ls;; esac) -pab", "mysql -h $(case $x in a) ls;; esac ) -pab",
    "mysql -h $( (a; b); c) -pab", "a`which mysql; b) ; c` -pab", "mysql -h $(date; case $x in a) ls;; esac) -pab", `mysql -h "$(grep "x\ny" f)" -pab`,
    `mkdir "$(ssh db "mysql \\\\\n -pab ")"`, 'mkdir "$(ssh db "mysql -h a\\`date; ls\\` -pab ")"',
  ])("the client's command goes on after a separator in $(…): %s", line => {
    const value = /-p([a-z]+)/.exec(line)![1]!; expect(mask(line)).toBe(line.replace(`-p${value}`, R));
  });
  it("a text whose quotes don't add up: what was masked before M-5481 stays masked", () => {
    for (const line of [`mysql '$(a; b) -p'ls -p'; "-psEcReT1 `, "mysql  '$(\n-p'-p'-psEcReT1 x-psEcReT1 '", `x $(mysql; b) -p'mysql mysql '-psEcReT1 x-p"sEcReT1 x" ls )`]) expect(mask(line)).not.toContain("sEcReT1");
    // The same where a doubled backslash before a new line goes on (#5907 review).
    for (const line of ["\"$(ssh db \"mysql ' \\\"\\\\\n-pab'-p'sEcReT1 sEcReT1'`", "mysql -h \"$(grep \"x\" '\\\\\n-pab'-p'sEcReT1 sEcReT1' \\\" "])
      expect(mask(line)).not.toContain("sEcReT1");
  });
  it.each([
    "mysql -h $(a; b); mkdir -pv x", "mysql -h $(a; b) x\nmkdir -pv x", "echo $(date; mysql -u r) ; ls -pR", "(cd x; mysql -u r; ls -pR)", "mysql -u r (see\nmkdir -pv x", "mysql -h $(case $x in a) ls;; esac); mkdir -pv x",
    `mysql -h "$(grep "x|y" f)"; mkdir -pv x`, `mysql -h "$(grep "x|y" " )"; mkdir -pv x`, "mysql -h a`date; ls`; mkdir -pv x",
    "mysql -h $(case $x in a) ls;; esac ); mkdir -pv x",
  ])("a command after it is not the client's: %s", line => { expect(mask(line)).toBe(line); });
  it("nor after a value at the end of $(…)", () => { expect(mask("mysql -h $(mysql -pcd); mkdir -pv x")).toBe("mysql -h $(mysql -p[REDACTED]; mkdir -pv x"); });
  it.each([
    "sudo find /etc/mysql -print", "ls mysql -pab $(date)", "find /etc/mysql -print; echo `date`", `bash -c "find /etc/mysql -print; ls mysql -pR"`, `find "/etc/mysql" -print`, `docker run --name "mysql" -p3306:3306 mysql:8`, "sudo gcc mysql.c -pthread",
    `{"command":"sh -c 'mysql -p'","description":"x"}`, `{"command":"mysql -p","description":"x"}`, `["mysql -p", "x"]`, `run("mysql -p", x)`, `(see "mysql -p"). Then`, `{"a":["mysql -p"],"b":1}`, "docker run --name mysql -p3306:3306 mysql:8", "docker run -v /srv/mysql:/d -p 1:1 -p3306:3306 mysql:8", "find /etc/mysql -name x -print",
    `{"command":"sh -c 'mysql -p'\\nls"}`, `["mysql -p","next"]`,
  ])("and what follows a closed string stays: %s", line => { expect(mask(line)).toBe(line); });

  it("is never weaker than #5731, on 30,000 lines put together at random", () => {
    const parts = ["mysql", "mysqldump", "/usr/bin/mysql", "mysql.exe", "-u root", "-psEcReT1", "-p'sEcReT1 sEcReT1'", '-p"sEcReT1 sEcReT1"', '-p\\"sEcReT1 sEcReT1\\"', "-psEcReT1\\ sEcReT1", "-p$(echo sEcReT1)", '-p"$(echo "sEcReT1")"', "-p`echo sEcReT1`",
      '"-psEcReT1 sEcReT1"', "-p", "-e 'a;b'", '-e "a|b"', "shop", "don't", ";", "&&", "|", "\n", "\\\n", '"', "'", "`", "(", ")", "$(", "\\", '\\"', "bash -c", "=", ",", "docker run", "find", "ls", "-print", "-pthread", "-pab\u00a0sEcReT1", "-pab\fsEcReT1", "-pab\u3000sEcReT1", '-pab"}sEcReT1', '-pab",sEcReT1', "-pab')sEcReT1", `-pab'"sEcReT1`, `-pab"'sEcReT1`, " ", " ", " ", " ", " ", " ", " "];
    let seed = 5341, hidden = 0;
    const random = () => { seed = (seed + 0x6D2B79F5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
    const weaker: string[] = [];
    for (let n = 0; n < 30_000; n++) {
      let line = "";
      for (let k = 3 + Math.floor(random() * 14); k--;) line += parts[Math.floor(random() * parts.length)]! + (random() < 0.7 ? " " : "");
      const before = shown(maskAsBefore(line)), now = shown(mask(line));
      if (now > before) weaker.push(line);
      if (before < shown(line)) hidden++;
    }
    expect(weaker).toEqual([]); expect(hidden).toBeGreaterThan(4_000);
  });

  it("knows the clients in any case, and the ones the first list left out", () => {
    for (const client of ["MYSQL", "MySQL.EXE", "MySqlDump", "mysqlsh", "mysqlpump", "mysqlslap", "mysqlbinlog", "mysql_upgrade", "mariadb-check", "mariadb-import", "mariadb-show", "MariaDB-Dump", "C:\\Program` Files\\MySQL\\mysql.exe", '"/opt/my sql/mysql"'])
      expect(mask(`${client} -u root -pMadeUp1 shop`), client).toBe(`${client} -u root ${R} shop`);
  });

  it("masks a value that runs a command or names a variable, to its real end", () => {
    for (const value of ["$(echo MadeUp1 | base64 -d)", '"$(echo "made up" | tr a b)"', "$(printf '%s)' $(cat pw))x", "`echo MadeUp1 | rev`", '"`echo MadeUp1`"', "${PW:-MadeUp1}", "$'made\\'up 1'", '"$PW"'])
      expect(mask(`mysql -u root -p${value} shop; ls -la`), value).toBe(`mysql -u root ${R} shop; ls -la`);
  });

  it("a separator inside a quoted argument does not end the command", () => {
    expect(mask(`mysql -u root -e "use shop; select 1 | 2" -pMadeUp1`)).toBe(`mysql -u root -e "use shop; select 1 | 2" ${R}`);
    expect(mask("mysql -e 'select 1;\nselect 2;' -pMadeUp1 shop")).toBe(`mysql -e 'select 1;\nselect 2;' ${R} shop`);
    expect(mask(`docker exec mysql sh -c "mysql -u root -pMadeUp1 shop"`)).toBe(`docker exec mysql sh -c "mysql -u root ${R} shop"`);
  });

  it("masks an argument quoted as a whole, and a quote closed around the variable", () => {
    expect(mask(`mysql -u root "-pmade up" shop`)).toBe(`mysql -u root "${R}" shop`);
    expect(mask(`mysql -u root '-pmade up'tail shop`)).toBe(`mysql -u root '${R} shop`);
    for (const q of ["'", '"']) expect(mask(`mysql -u root ${q}-pmade up shop\nls`)).toBe(`mysql -u root ${q}${R}\nls`);   // cut before its end
    expect(mask(`ssh db 'mysql -u root -p'"made up"' shop'`)).toBe(`ssh db 'mysql -u root ${R} shop'`);
  });

  it("keeps what follows the command visible: a permission card must show all of it", () => {
    expect(mask(`bash -c "mysql -pMadeUp1" && rm -rf "$HOME/x"`)).toBe(`bash -c "mysql ${R}" && rm -rf "$HOME/x"`);
    expect(mask(`bash -c "mysql -u root -p" && rm -rf "$HOME/x"`)).toBe(`bash -c "mysql -u root -p" && rm -rf "$HOME/x"`);
    expect(mask("Run `mysql -pMadeUp1` and then `rm -rf x`.")).toBe(`Run \`mysql ${R}\` and then \`rm -rf x\`.`);
    expect(mask("mysql -p'made up'; rm -rf 'x'")).toBe(`mysql ${R}; rm -rf 'x'`);
  });

  it("leaves another command's own -p… alone", () => {
    for (const plain of [
      "find /etc/mysql -name '*.cnf' -print", "find /var/lib/mysql -prune -o -print0", "find /etc/mysql -perm 600 -path '*x'",
      "docker run -d --name mysql -p3306:3306 mysql:8", "docker run --name mysql -p127.0.0.1:3307:3306/tcp mysql", "podman create --name mysql -p3306:3306 mysql",
      "gcc -o mysql main.c -pthread", "g++ -I/usr/include/mysql db.cc -pthread", "mkdir /var/lib/mysql -pv", "sudo cp /etc/mysql /backup/mysql -pr",
      "mysql -u root -p shop", "mysql -P3306 -u root", "my_mysql -pfoo", "mysql_config -pfoo", "apt install mysql-client; ssh -p8080 host",
    ]) expect(mask(plain), plain).toBe(plain);
    // The same shapes after the client itself are passwords.
    for (const value of ["rint", "thread", "3306:3306", "v"]) expect(mask(`mysql -u root -p${value} shop`), value).toBe(`mysql -u root ${R} shop`);
    expect(mask("find . -name x -exec mysql -u root -pMadeUp1 {} +")).toBe(`find . -name x -exec mysql -u root ${R} {} +`);
    expect(mask("docker run --rm mysql mysql -h db -pMadeUp1")).toBe(`docker run --rm mysql mysql -h db ${R}`);
  });

  it("the work grows with the text only: 16 times the text takes nowhere near 256 times as long", () => {
    const time = (text: string) => { let best = Infinity; for (let k = 0; k < 5; k++) { const t = performance.now(); mask(text); best = Math.min(best, performance.now() - t); } return best; };
    const shapes: Record<string, (n: number) => string> = {
      "words": n => `mysql ${"ab ".repeat(n)}-pMadeUp1`, "one long word": n => `mysql ${"a".repeat(3 * n)}`, "names": n => "mysql ".repeat(n), "values": n => `mysql ${"-pa ".repeat(n)}`,
      "open quotes": n => `mysql ${"-p'a ".repeat(n)}`, "escaped quotes": n => `mysql ${'-p\\"a '.repeat(n)}`, "one escaped quote each line": n => `mysql \\\n${'-p\\"a \\\n'.repeat(n)}`, "backticks": n => `mysql -p${"`a".repeat(n)}`,
      "substitutions": n => `mysql -p${"$(".repeat(n)}`, "backslashes": n => `mysql -p"${"\\".repeat(3 * n)}`, "quotes in words": n => `mysql ${`a="b' `.repeat(n)}`, "escaped quotes before a quote": n => `mysql "${'\\" '.repeat(n)}`, "JSON": n => JSON.stringify({ a: JSON.stringify({ c: "mysql -p'a b' \"x\" ".repeat(n / 8) }) }), "layers side by side": n => `mysql ${`-e "x 'y' z" `.repeat(n / 4)}`, "layers that never close": n => `mysql ${`("'\`$( `.repeat(n)}`, "lines of escaped quotes": n => 'mysql \\"a -p\\"b\n'.repeat(n / 4), "values in backticks": n => `mysql ${"-p`a` ".repeat(n)}`, "closing marks": n => `mysql ${`'-pa'${")".repeat(40)} `.repeat(n / 8)}`, "white space before a quote": n => `mysql ${`${" ".repeat(40)}'x y'`.repeat(n / 8)}`, "stray quotes and pieces of JSON": n => `mysql ${`"x' \\"y `.repeat(n)}`, "commas": n => `["mysql"${',"-p"'.repeat(n)}]`,
    };
    for (const [name, make] of Object.entries(shapes)) {
      const n = name === "values in backticks" ? 17_000 : 4_000, small = time(make(n)), large = time(make(16 * n));   // that one is quick: it shows only on more text
      expect(large, `${name}: ${small.toFixed(2)} ms, then ${large.toFixed(2)} ms`).toBeLessThan(Math.max(40, small * 80));
    }
  }, 30_000);

  it("is the rule the Log, the chat's steps and the permission cards use", () => {
    // A command as a list of its words (each is masked by itself, so the client's name is another string).
    const step = (input: unknown) => { const s = {} as LogStep; inputOf(s, input); return JSON.stringify(s); };
    expect(step({ command: ["sudo", "/usr/bin/mysql", "-u", "root", "-pmade up", "-p", "shop"] })).toContain(R);
    expect(step({ command: ["sudo", "/usr/bin/mysql", "-u", "root", "-pmade up", "-p", "shop"] })).not.toContain("made up");
    expect(step({ command: ["mkdir", "-pv", "mysql"] })).toContain("-pv");
    expect(maskSecrets("MYSQL -u root \\\n -p'made up' shop")).toBe(`MYSQL -u root \\\n ${R} shop`);
  });
});
