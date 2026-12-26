import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { decodePng } from "../src/web-png.js";

for (const prefix of ["", "hub-"]) {
  it.each([180, 192, 512])(`${prefix || "dashboard-"}%i has a flat, opaque tile and a centred Ag`, size => {
    const name = prefix + (size === 180 ? "apple-touch-icon.png" : `icon-${size}.png`);
    const bytes = readFileSync(new URL(`../src/ui/icons/${name}`, import.meta.url));
    const { width, height, data } = decodePng(bytes, { maxSide: 512 });
    expect([width, height]).toEqual([size, size]);
    const background = prefix ? 0x1d5fae : 0xe5eaf0;
    const ink = prefix ? 0xe5eaf0 : 0x14273d;
    let left = size, top = size, right = -1, bottom = -1, badge = false;
    for (let i = 0; i < size * size; i++) {
      const x = i % size, y = Math.floor(i / size), p = i * 4;
      const rgb = (data[p]! << 16) | (data[p + 1]! << 8) | data[p + 2]!;
      if (data[p + 3] !== 255) throw new Error(`Transparent pixel at ${x},${y}`);
      if (Math.min(x, y, size - x - 1, size - y - 1) < size * 0.08 && rgb !== background) {
        throw new Error(`Unexpected frame at ${x},${y}`);
      }
      if (rgb === 0xcfe8ff) badge = true;
      if (rgb !== ink) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    expect(badge).toBe(Boolean(prefix));
    expect(Math.abs(left + right + 1 - size)).toBeLessThanOrEqual(2);
    expect(Math.abs(top + bottom + 1 - size)).toBeLessThanOrEqual(2);
    expect((right - left + 1) / size).toBeCloseTo(0.67, 1);
  });
}
