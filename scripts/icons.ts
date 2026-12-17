import sharp from "sharp";

for (const [src, out, size] of [
  ["public/icons/icon.svg", "public/icons/icon-192.png", 192],
  ["public/icons/icon.svg", "public/icons/icon-512.png", 512],
  ["public/icons/maskable.svg", "public/icons/maskable-512.png", 512],
] as const) {
  await sharp(src).resize(size, size).png().toFile(out);
  console.log(out);
}
