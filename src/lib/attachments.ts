import { bytesToBase64 } from "@/lib/base64";

/*
 * Size limits for file messages. The relay accepts at most 512 KB per message, and a file grows about 1.8× on the
 * way there (base64 in the message, then the encrypted message encoded again), so anything over about 290 KB is
 * refused and would sit in the outbox. Each message is also kept on the phone, encrypted twice more, in storage
 * of only a few megabytes, so images are kept well below that.
 */
export const MAX_FILE_BYTES = 270 * 1024;
export const MAX_IMAGE_BYTES = 200 * 1024;
/** Photos larger than this are not even opened for resizing. */
const MAX_SOURCE_IMAGE_BYTES = 40 * 1024 * 1024;
/** Longest side after resizing; tried in turn until the image fits. */
const SIDES = [1600, 1280, 1024, 800];
const QUALITIES = [0.82, 0.7, 0.58];
/** Formats sent unchanged when already small enough. */
const PASS_THROUGH = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

export type Attachment = { name: string; type: string; data: string };

export class AttachmentError extends Error {}

async function fileToBase64(file: Blob): Promise<string> {
  return bytesToBase64(new Uint8Array(await file.arrayBuffer()));
}

function loadImage(file: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(file);
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new AttachmentError("This image format can't be opened on this device."));
    image.src = url;
  }).finally(() => URL.revokeObjectURL(url)) as Promise<HTMLImageElement>;
}

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new AttachmentError("The image could not be prepared."))), "image/jpeg", quality),
  );
}

/** Scales a photo down and re-encodes it as JPEG until it fits MAX_IMAGE_BYTES. */
async function shrinkImage(file: File): Promise<Attachment> {
  const image = await loadImage(file);
  const width = image.naturalWidth, height = image.naturalHeight;
  if (!width || !height) throw new AttachmentError("This image is empty.");
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) throw new AttachmentError("The image could not be prepared.");
  for (const side of SIDES) {
    const scale = Math.min(1, side / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    // JPEG has no transparency: a white background keeps transparent PNGs readable.
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of QUALITIES) {
      const blob = await toJpeg(canvas, quality);
      if (blob.size <= MAX_IMAGE_BYTES) {
        const base = file.name.replace(/\.[^.]+$/, "") || "photo";
        return { name: `${base}.jpg`, type: "image/jpeg", data: await fileToBase64(blob) };
      }
    }
  }
  throw new AttachmentError("This image is too detailed to send. Try a screenshot or a smaller photo.");
}

/**
 * Reads a picked file into a message attachment. Images are resized to fit; other files must already be within
 * the limit. Throws AttachmentError with a message for the person.
 */
export async function prepareAttachment(file: File): Promise<Attachment> {
  if (file.type.startsWith("image/")) {
    if (file.size <= MAX_IMAGE_BYTES && PASS_THROUGH.has(file.type)) {
      return { name: file.name, type: file.type, data: await fileToBase64(file) };
    }
    if (file.size > MAX_SOURCE_IMAGE_BYTES) throw new AttachmentError("This image is too large to open.");
    return shrinkImage(file);
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new AttachmentError(`Files can be up to ${Math.floor(MAX_FILE_BYTES / 1024)} KB for end-to-end encrypted transfer.`);
  }
  return { name: file.name, type: file.type || "application/octet-stream", data: await fileToBase64(file) };
}
