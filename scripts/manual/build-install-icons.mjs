// Run from the repo root with Node and FFmpeg (librsvg). Keep the tab artwork
// intact, but give home screens square tiles so the OS supplies the only mask.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const dir = "src/ui/icons";
for (const prefix of ["", "hub-"]) {
  const source = readFileSync(`${dir}/${prefix}favicon.svg`, "utf8");
  // The Ag paths span x=8.5..51.5, y=18..53 in a 64-unit viewBox.
  // Centre the ink at (32,32) and tuck the Hub badge inside the iOS corners.
  const tile = source
    .replace(/<rect [^>]*fill="(#[0-9a-f]+)"[^>]*\/>/, '<rect width="64" height="64" fill="$1"/>')
    .replace('translate(0 -2)', 'translate(2 -3.5)')
    .replace('<g fill="none"', '<g transform="translate(-5 2)" fill="none"')
    .replace('<g fill="#cfe8ff"', '<g transform="translate(-5 2)" fill="#cfe8ff"');
  for (const side of [180, 192, 512]) {
    const name = side === 180 ? "apple-touch-icon.png" : `icon-${side}.png`;
    const png = execFileSync("ffmpeg", [
      "-loglevel", "error", "-f", "image2pipe", "-frame_size", String(Buffer.byteLength(tile)), "-c:v", "librsvg",
      "-width", String(side), "-height", String(side), "-i", "pipe:0",
      "-frames:v", "1", "-pix_fmt", "rgb24", "-threads", "1", "-c:v", "png", "-f", "image2pipe", "pipe:1",
    ], { input: tile });
    writeFileSync(`${dir}/${prefix}${name}`, png);
    if (!prefix && side === 180) writeFileSync(`website/public/${name}`, png);
  }
}
