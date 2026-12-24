import { z } from 'zod';
import { hyperAppBytes, hyperAppContract } from './HyperAppCapability';

/** Limits of the vision capability: the image a call may send, and the side the model works at. */
export const HYPER_APP_VISION_LIMITS = { bytes: 32 * 1024 * 1024, side: 4096, modelSide: 1024 } as const;

/**
 * The background removal model: IS-Net for general use (Apache-2.0, notices/vision.md), as an ONNX file. HyperTask does not
 * ship it: the person downloads it from this pinned address, or picks a copy of the same file. Either way it must have
 * exactly this size and SHA-256, and it is kept as `<support>/hyper_apps/models/<sha256>.onnx`.
 */
export const HYPER_APP_VISION_MODEL = {
  name: 'IS-Net',
  licence: 'Apache-2.0',
  url: 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/isnet-general-use.onnx',
  host: 'github.com',
  size: 178_648_008,
  sha256: '60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a',
} as const;

/** How recent the person's last click in the app must be for the model question to show. */
export const HYPER_APP_VISION_GESTURE_MS = 600_000;

/**
 * The vision capability (docs/HYPER_CAPABILITIES.md): background removal on this computer. `removeBackground` is exported
 * by the runtime (HyperTheatreFiles.ts) and calls `vision.cutout`.
 */
export const hyperAppVision = hyperAppContract({
  id: 'vision',
  methods: {
    /**
     * `{data}` (a PNG or JPEG) -> `{data}`: a PNG of the same size whose background is transparent. No time limit: the
     * first call may download the model.
     */
    'vision.cutout': { args: z.strictObject({ data: hyperAppBytes(HYPER_APP_VISION_LIMITS.bytes) }), timeoutMs: 0, jsonBytes: 4096 },
  },
  // One image at a time across all apps: the model needs about a gigabyte while it works.
  concurrency: 1,
  manifest: [
    { name: 'removeBackground', hidden: false, signature: 'removeBackground(source:Blob|HTMLCanvasElement|string data: or blob: URL): Promise<Blob> (PNG with transparent background, same size, on this device; rejects when unavailable, so catch it)' },
  ],
  prompt: [
    "Background removal (import { removeBackground, can } from 'hyper'): `await removeBackground(image)` resolves a PNG Blob of the same size with the background made transparent. It runs on this computer.",
    `- The image is a Blob, a canvas, or a data: or blob: URL of a PNG or JPEG, up to ${HYPER_APP_VISION_LIMITS.side} px on its longest side and ${HYPER_APP_VISION_LIMITS.bytes / 1024 / 1024} MB.`,
    '- Call it from a click handler, never on load. The first time, HyperTask may ask the person to download the model; it shows its own question, progress and messages, so never build a download screen or your own error text for it.',
    '- It rejects when the person declines or it fails (HyperTask already told them): catch it and leave the image as it was. Disable the button and show a busy state while it runs; one image can take several seconds.',
    '- Show the button only when `can.removeBackground` is true. Show the result with URL.createObjectURL(blob) on a checkerboard background, and save it with saveFile(\'name.png\', blob).',
  ].join('\n'),
  aliases: { removeBg: 'removeBackground', removeBG: 'removeBackground', cutout: 'removeBackground', cutOut: 'removeBackground', removeImageBackground: 'removeBackground', bgRemove: 'removeBackground' },
  packageHints: [[
    /^(?:@imgly\/background-removal(?:-node)?|rembg|rembg-node|@huggingface\/transformers|@xenova\/transformers|onnxruntime-web|onnxruntime-node|@mediapipe\/.+|@tensorflow\/.+|@tensorflow-models\/.+|remove\.bg)$/,
    "Use removeBackground(image) from 'hyper': it removes backgrounds on this computer.",
  ]],
  // The checkers rehearse with the image unchanged: no model there.
  mock: { 'vision.cutout': args => ({ data: args && args.data }) },
});
