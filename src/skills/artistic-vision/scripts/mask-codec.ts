/**
 * Binary mask encoding, decoding, dilation, and union helpers for `art mask-ui`.
 *
 * Contract (shared with `art edit --mask` / `art edit --request`):
 * - Lossless PNG, single channel (grayscale b-w, no alpha)
 * - White (255) = edit, Black (0) = keep
 * - Exact same width and height as the base image
 */

import sharp from "sharp";

const INF = 1e20;

/**
 * 1D squared Euclidean distance transform (Felzenszwalb & Huttenlocher, 2012).
 * Computes min_q ((x - q)^2 + f[q]) for all x in [0, n) in O(n) time.
 */
function edt1d(
  f: Float64Array,
  n: number,
  out: Float64Array,
  v: Int32Array,
  z: Float64Array
): void {
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;

  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }

  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const dx = q - v[k];
    out[q] = dx * dx + f[v[k]];
  }
}

/** Threshold arbitrary grayscale bytes into strict binary 0 or 255. */
export function thresholdToBinary(pixels: Uint8Array, threshold = 128): Uint8Array {
  const out = new Uint8Array(pixels.length);
  for (let i = 0; i < pixels.length; i++) {
    out[i] = pixels[i] >= threshold ? 255 : 0;
  }
  return out;
}

/**
 * Exact circular dilation of a binary mask by `radius` pixels using a 2-pass
 * squared Euclidean distance transform. Runs in O(width * height) regardless
 * of radius and always returns strict 0/255 bytes.
 */
export function dilateBinaryMask(
  mask: Uint8Array,
  width: number,
  height: number,
  radius: number
): Uint8Array {
  const expected = width * height;
  if (mask.length !== expected) {
    throw new Error(`Mask byte length ${mask.length} does not match ${width}x${height}`);
  }
  const binary = thresholdToBinary(mask);
  const r = Math.max(0, Math.round(radius));
  if (r === 0) return binary;

  let anyWhite = false;
  for (let i = 0; i < expected; i++) {
    if (binary[i] === 255) {
      anyWhite = true;
      break;
    }
  }
  if (!anyWhite) return binary;

  const maxDim = Math.max(width, height);
  const f = new Float64Array(maxDim);
  const d = new Float64Array(maxDim);
  const v = new Int32Array(maxDim);
  const z = new Float64Array(maxDim + 1);
  const pass1 = new Float64Array(expected);

  // Horizontal pass: distance from white pixels along each row.
  for (let y = 0; y < height; y++) {
    const rowOffset = y * width;
    for (let x = 0; x < width; x++) {
      f[x] = binary[rowOffset + x] === 255 ? 0 : INF;
    }
    edt1d(f, width, d, v, z);
    for (let x = 0; x < width; x++) {
      pass1[rowOffset + x] = d[x];
    }
  }

  // Vertical pass: combine squared distances along each column.
  const out = new Uint8Array(expected);
  const rSq = r * r;
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      f[y] = pass1[y * width + x];
    }
    edt1d(f, height, d, v, z);
    for (let y = 0; y < height; y++) {
      out[y * width + x] = d[y] <= rSq ? 255 : 0;
    }
  }

  return out;
}

/**
 * Decode any PNG mask (1-channel grayscale, 3-channel RGB, opaque RGBA, or
 * white-on-transparent canvas RGBA) into strict binary 0/255 bytes.
 * Rejects PNGs whose pixel dimensions do not match the base image.
 */
export async function decodeMaskPngToBinary(
  pngBuffer: Buffer,
  expectedWidth: number,
  expectedHeight: number
): Promise<Uint8Array> {
  const meta = await sharp(pngBuffer).metadata();
  if (!meta.width || !meta.height) {
    throw new Error("Could not read mask PNG dimensions.");
  }
  if (meta.width !== expectedWidth || meta.height !== expectedHeight) {
    throw new Error(
      `Mask dimensions (${meta.width}x${meta.height}) do not match image dimensions (${expectedWidth}x${expectedHeight}).`
    );
  }

  // Flattening onto black preserves grayscale/RGB white=255/black=0 and maps
  // white-on-transparent canvas exports cleanly to luminance = alpha.
  const { data, info } = await sharp(pngBuffer)
    .flatten({ background: { r: 0, g: 0, b: 0 } })
    .toColourspace("b-w")
    .raw()
    .toBuffer({ resolveWithObject: true });

  if (info.channels !== 1 || data.length !== expectedWidth * expectedHeight) {
    throw new Error(`Unexpected decoded mask shape: ${info.width}x${info.height}x${info.channels}`);
  }

  return thresholdToBinary(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
}

/** Encode a binary mask (0 or 255) into a lossless single-channel PNG. */
export async function encodeBinaryMaskPng(
  mask: Uint8Array,
  width: number,
  height: number
): Promise<Buffer> {
  if (mask.length !== width * height) {
    throw new Error(`Mask byte length ${mask.length} does not match ${width}x${height}`);
  }
  const binary = thresholdToBinary(mask);
  return sharp(binary, { raw: { width, height, channels: 1 } })
    .toColourspace("b-w")
    .png({ compressionLevel: 9, palette: false })
    .toBuffer();
}

/**
 * Encode a binary mask into an RGBA PNG (white opaque where 255, transparent
 * where 0) so the browser canvas can draw a pre-loaded mask directly.
 */
export async function encodeOverlayRgbaPng(
  mask: Uint8Array,
  width: number,
  height: number
): Promise<Buffer> {
  const expected = width * height;
  if (mask.length !== expected) {
    throw new Error(`Mask byte length ${mask.length} does not match ${width}x${height}`);
  }
  const rgba = new Uint8Array(expected * 4);
  for (let i = 0; i < expected; i++) {
    if (mask[i] >= 128) {
      const o = i * 4;
      rgba[o] = 255;
      rgba[o + 1] = 255;
      rgba[o + 2] = 255;
      rgba[o + 3] = 255;
    }
  }
  return sharp(rgba, { raw: { width, height, channels: 4 } })
    .png({ compressionLevel: 6 })
    .toBuffer();
}

/** Pixel-wise union (logical OR) of one or more equal-size binary masks. */
export function unionBinaryMasks(masks: Uint8Array[]): Uint8Array {
  if (masks.length === 0) {
    throw new Error("unionBinaryMasks requires at least one mask.");
  }
  const len = masks[0].length;
  const out = new Uint8Array(len);
  for (const m of masks) {
    if (m.length !== len) {
      throw new Error("All masks in a union must have the same byte length.");
    }
    for (let i = 0; i < len; i++) {
      if (m[i] >= 128) out[i] = 255;
    }
  }
  return out;
}

/** Count pixels marked for editing (value >= 128). */
export function countWhitePixels(mask: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] >= 128) count++;
  }
  return count;
}

/** Decode a base64 PNG string or data URL (`data:image/png;base64,...`). */
export function decodeBase64Png(input: string): Buffer {
  const prefix = /^data:image\/png;base64,/i;
  const raw = input.replace(prefix, "").trim();
  if (!raw) {
    throw new Error("Empty mask PNG payload.");
  }
  return Buffer.from(raw, "base64");
}
