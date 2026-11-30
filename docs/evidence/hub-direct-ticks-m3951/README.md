# A 1:1 Hub chat sends like the Fleet chat (M-3951, UI-1 + UI-2)

These are real-app captures from `scripts/manual/smoke/smoke-hub-direct-ticks-m3951.mts`. The smoke runs a real Hub (HTTPS and SQLite) with a synthetic directory and a scripted member link. It starts no Fleet, no agent and no native process, and it touches no live Hub.

In each case one question goes to an agent named "Notes" and is walked through the Hub's stages:

| Step | What happens | Mark on my message |
|---|---|---|
| `sending` | The send's POST is held, as on a slow Hub. | **◷**, with the box already empty |
| `delivered` | The Fleet's receipt arrives. | **✓**, handed over |
| `working` | The begin lease and the agent's "working" state arrive. | **✓✓**, the agent has it, with 「Notes 正在處理」 / "Notes is working on it" |

The marks are the Fleet chat's own (`chat-render.js` `deliveryHtml`). They use the same glyphs, words and place, so a ✓✓ is a little wider than a ◷, as it is in the Fleet chat.

Cases: desk light en, desk dark zh-TW, phone light zh-TW and phone dark en. Each has `<case>-sending.png`, `<case>-delivered.png` and `<case>-working.png`.

`base-<case>-sending.png` and `base-<case>-working.png` are the same smoke on the base (`ce1ecddd7`, `BASELINE=1`). While the send is pending there is no bubble and the words are still in the box. The message never gets a mark, which is what the user reported.

`checks.json` records, per case and step: the mark (`tick-queued`, `tick-processing` or `tick-delivered`), whether the box was empty and the bubble was drawn while sending, and whether the work bar showed. It also records no page errors and no requests to any other origin. `checks-baseline.json` is the base run: no mark at any step.
