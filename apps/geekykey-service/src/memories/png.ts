// PNG stores CRC-32 over the four-byte chunk name and its payload.
const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  let value = byte;
  for (let bit = 0; bit < 8; bit++) {
    value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  }
  return value;
});

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return ~crc >>> 0;
}

// Optional format check for static artwork. Check the container, including
// the end of the file, without inflating untrusted pixels inside the Worker.
export function inspectPng(bytes: Uint8Array): "image/png" | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 8 || view.getBigUint64(0) !== 0x89504e470d0a1a0an) return null;
  let data = false;
  for (let start = 8; start + 12 <= bytes.length;) {
    const length = view.getUint32(start);
    const end = start + 12 + length;
    if (end > bytes.length) return null;
    if (crc32(bytes.subarray(start + 4, end - 4)) !== view.getUint32(end - 4)) return null;
    const type = String.fromCharCode(...bytes.subarray(start + 4, start + 8));
    if (start === 8) {
      if (type !== "IHDR" || length !== 13 || !view.getUint32(16) || !view.getUint32(20))
        return null;
    } else if (type === "IDAT") {
      data ||= length > 0;
    } else if (type === "IEND") {
      return data && length === 0 && end === bytes.length ? "image/png" : null;
    } else if (type !== "PLTE" && type !== "tRNS") {
      return null;
    }
    start = end;
  }
  return null;
}
