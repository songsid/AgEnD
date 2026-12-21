import { once } from "node:events";
import { createServer, type Socket } from "node:net";

function decodeQuoted(value: string) {
  return Buffer.from(value.replace(/=\n/g, "").replace(/=([0-9A-F]{2})/g,
    (_, hex) => String.fromCharCode(parseInt(hex, 16))), "latin1").toString();
}

export async function fakeSmtp({ advertiseAuth = false } = {}) {
  const commands: string[] = [];
  const sockets = new Set<Socket>(), received: { to: string; subject: string; text: string; html: string; mime: string }[] = [];
  let reject = false;
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    socket.setEncoding("utf8");
    socket.write("220 fixture.example.test ESMTP\r\n");
    let buffer = "", data: string[] | undefined, to = "";
    socket.on("data", chunk => {
      buffer += chunk;
      while (buffer.includes("\r\n")) {
        const i = buffer.indexOf("\r\n"), line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        if (data) {
          if (line !== ".") { data.push(line.replace(/^\.\./, ".")); continue; }
          const boundary = data.indexOf("");
          const header = data.slice(0, boundary).join("\n").replace(/\n[ \t]+/g, " ");
          const body = data.slice(boundary + 1).join("\n");
          const delimiter = /boundary="([^"]+)"/i.exec(header)?.[1];
          const parts = delimiter ? body.split("--" + delimiter).slice(1, -1) : [header + "\n\n" + body];
          const part = (type: string) => {
            const raw = parts.find(p => p.toLowerCase().includes("content-type: " + type));
            if (!raw) return "";
            const split = raw.indexOf("\n\n"), headers = raw.slice(0, split), value = raw.slice(split + 2).trimEnd();
            if (/Content-Transfer-Encoding: base64/i.test(headers)) return Buffer.from(value, "base64").toString();
            return /Content-Transfer-Encoding: quoted-printable/i.test(headers) ? decodeQuoted(value) : value;
          };
          const subject = (/^Subject: (.*)$/im.exec(header)?.[1] ?? "").replace(/\?=\s+=\?/g, "?==?")
            .replace(/=\?UTF-8\?([BQ])\?([^?]+)\?=/gi, (_, encoding, word) =>
              encoding.toUpperCase() === "B" ? Buffer.from(word, "base64").toString() : decodeQuoted(word.replaceAll("_", " ")));
          if (!reject) received.push({ to, subject, text: part("text/plain"), html: part("text/html"), mime: data.join("\r\n") });
          data = undefined;
          socket.write(reject ? "451 synthetic relay failure\r\n" : "250 accepted\r\n");
        } else if (/^(EHLO|HELO) /i.test(line)) {
          socket.write(advertiseAuth ? "250-fixture.example.test\r\n250 AUTH PLAIN LOGIN\r\n" : "250 fixture.example.test\r\n");
        } else if (line === "STARTTLS" || line.startsWith("AUTH ")) {
          const command = line.split(" ", 1)[0]!;
          commands.push(command);
          socket.write(command === "AUTH" ? "535 Authentication refused\r\n" : "502 STARTTLS unavailable\r\n");
        } else if (/^RCPT TO:/i.test(line)) { to = line.slice(8).trim(); socket.write("250 recipient\r\n"); }
        else if (/^MAIL FROM:/i.test(line)) socket.write("250 sender\r\n");
        else if (line === "DATA") { data = []; socket.write("354 end with dot\r\n"); }
        else if (line === "QUIT") socket.end("221 goodbye\r\n");
        else socket.write("500 unexpected command\r\n");
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { commands, received, port: (server.address() as { port: number }).port, reject: () => { reject = true; }, async close() {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
  } };
}
