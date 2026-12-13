/**
 * Bytes to base64, in 32 KB slices. `btoa(String.fromCharCode(...bytes))` passes every byte as a separate function
 * argument, which overflows the call stack ("Maximum call stack size exceeded") once the data reaches tens of
 * kilobytes, so an image or file message failed to save. Slicing keeps each call well under the engines' limits
 * (JavaScriptCore on iOS allows fewer arguments than V8).
 */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}
