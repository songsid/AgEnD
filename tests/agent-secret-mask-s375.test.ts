import { once } from "node:events";
import { expect, it } from "vitest";
import { agentSecretMask } from "../src/agent-secret-mask.js";

it("masks exact values across byte and UTF-8 boundaries without shortening the final output", async () => {
  const filter = agentSecretMask([
    { reference: "fixture.long", value: "甲乙丙丁ABCDE" },
    { reference: "fixture.ascii", value: "abcdefghi" },
    { reference: "fixture.short", value: "甲乙丙丁" },
  ]);
  const output: Buffer[] = [];
  filter.on("data", chunk => output.push(chunk));
  const ended = once(filter, "end");
  for (const byte of Buffer.from("abcdefghi / 甲乙丙丁ABCDE / abcdefghi / 甲乙丙丁!")) {
    filter.write(Buffer.from([byte]));
  }
  filter.end();
  await ended;
  expect(Buffer.concat(output).toString()).toBe("«fixture.ascii» / «fixture.long» / «fixture.ascii» / 甲乙丙丁!");
});

it("takes the longer match at the same offset without treating a mask label as input", async () => {
  const filter = agentSecretMask([
    { reference: "fixture.short", value: "test1234" },
    { reference: "fixture.long", value: "test1234-long" },
  ]);
  const output: Buffer[] = [];
  filter.on("data", chunk => output.push(chunk));
  const ended = once(filter, "end");
  filter.write("test1234");
  filter.end("-long test1234");
  await ended;
  expect(Buffer.concat(output).toString()).toBe("«fixture.long» «fixture.short»");
});
