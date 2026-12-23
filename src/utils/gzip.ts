import { gunzipSync } from 'fflate'

// Gzip data always starts with the magic bytes 1f 8b; anything else passes through unchanged.
export const gunzipIfCompressed = (payload: Uint8Array | Buffer): Buffer => {
  if (payload.length >= 2 && payload[0] === 0x1f && payload[1] === 0x8b) {
    const view = new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength)
    return Buffer.from(gunzipSync(view))
  }
  return Buffer.isBuffer(payload) ? payload : Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength)
}
