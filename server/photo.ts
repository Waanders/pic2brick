import sharp from "sharp";
import { PipelineError } from "../pipeline/errors.ts";
import type { Photo } from "./providers.ts";

const MAX_PIXELS = 60_000_000, MIN_SIDE = 128, MAX_SIDE = 2048;

/** Only these three formats reach the image library, whatever the file name says. */
function known(d: Uint8Array): boolean {
  const text = Buffer.from(d.subarray(0, 12)).toString("latin1");
  return text.startsWith("\xff\xd8\xff") || text.startsWith("\x89PNG\r\n\x1a\n") || (text.startsWith("RIFF") && text.endsWith("WEBP"));
}

/** Check the image and re-encode it. This applies rotation and drops metadata such as GPS. */
export async function cleanPhoto(data: Uint8Array): Promise<Photo> {
  const unreadable = new PipelineError("This file is not a readable JPEG, PNG or WebP photo.");
  if (!known(data)) throw unreadable;
  const open = () => sharp(data, { limitInputPixels: false, failOn: "error" });
  const { width, height, hasAlpha } = await open().metadata().catch(() => { throw unreadable; });
  if (width * height > MAX_PIXELS) throw new PipelineError("This photo has too many pixels. Use one below 60 megapixels.");
  if (Math.min(width, height) < MIN_SIDE) throw new PipelineError(`This photo is too small. Use at least ${MIN_SIDE} x ${MIN_SIDE} pixels.`);
  const im = open().autoOrient().resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true });
  const out = await (hasAlpha ? im.png() : im.jpeg({ quality: 93 })).toBuffer().catch(() => { throw unreadable; });
  return { data: new Uint8Array(out), type: hasAlpha ? "image/png" : "image/jpeg" };
}
