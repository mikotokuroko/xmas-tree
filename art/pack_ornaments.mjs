// Export the two transparent production sheets without changing the painted art.
// Bounds are in source pixels. Each hanging eye remains available to the renderer.
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const destination = new URL("../public/assets/ornaments/", import.meta.url);
await mkdir(destination, {recursive: true});
const sheets = {
  keepsakes: {
    letter: [69, 35, 502, 520],
    bauble: [726, 25, 425, 533],
    bell: [74, 672, 480, 538],
    drop: [762, 644, 355, 585]
  },
  storybook: {
    snowflake: [60, 6, 512, 592],
    horse: [624, 62, 598, 526],
    cottage: [33, 615, 571, 619],
    stocking: [695, 618, 488, 630]
  }
};
for (const [name, regions] of Object.entries(sheets)) {
  const source = fileURLToPath(new URL('../generated_images/ornaments-' + name + '.png', import.meta.url));
  for (const [id, [left, top, width, height]] of Object.entries(regions)) {
    await sharp(source).extract({left, top, width, height})
      .resize({height: 354}).webp({quality: 94, alphaQuality: 100, effort: 6})
      .toFile(fileURLToPath(new URL(id + '.webp', destination)));
  }
}
