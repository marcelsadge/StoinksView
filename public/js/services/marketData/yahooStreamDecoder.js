/**
 * Decoder for Yahoo Finance streamer messages. Each WebSocket message is JSON
 * { "type": "pricing", "message": "<base64>" } where the payload is a protobuf `PricingData`
 * record (the schema open-source clients such as yfinance use). Only the fields we need are mapped.
 */

/**
 * Decoded `PricingData` message. Fields absent from a message are left out.
 * @typedef {object} PricingData
 * @property {string} [id] Symbol.
 * @property {number} [price] Last trade price.
 * @property {number} [time] Trade time (epoch milliseconds).
 * @property {string} [currency]
 * @property {string} [exchange]
 * @property {number} [quoteType] Yahoo instrument type code.
 * @property {number} [marketHours] 0 pre-market, 1 regular, 2 post-market, 3 extended.
 * @property {number} [changePercent] Change from the previous close, in percent.
 * @property {number} [dayVolume] Cumulative shares traded today.
 * @property {number} [dayHigh]
 * @property {number} [dayLow]
 * @property {number} [change] Change from the previous close.
 * @property {string} [shortName]
 * @property {number} [openPrice]
 * @property {number} [previousClose]
 */

/** Protobuf field number → [property name, value type]. Unlisted fields are skipped. */
const FIELDS = {
  1: ['id', 'string'],
  2: ['price', 'float'],
  3: ['time', 'sint64'], // epoch milliseconds
  4: ['currency', 'string'],
  5: ['exchange', 'string'],
  6: ['quoteType', 'int'],
  7: ['marketHours', 'int'], // 0 pre-market, 1 regular, 2 post-market, 3 extended
  8: ['changePercent', 'float'],
  9: ['dayVolume', 'sint64'],
  10: ['dayHigh', 'float'],
  11: ['dayLow', 'float'],
  12: ['change', 'float'],
  13: ['shortName', 'string'],
  15: ['openPrice', 'float'],
  16: ['previousClose', 'float'],
};

const textDecoder = new TextDecoder();

/**
 * Extracts the base64 payload from a raw socket message (JSON envelope or bare base64).
 * @param {unknown} data `MessageEvent.data` from the streamer socket.
 * @returns {string | null} The base64 payload, or null for non-pricing or unreadable messages.
 */
export function unwrapStreamMessage(data) {
  if (typeof data !== 'string') return null;
  if (!data.startsWith('{')) return data;
  try {
    const envelope = JSON.parse(data);
    return envelope.type && envelope.type !== 'pricing' ? null : envelope.message ?? null;
  } catch {
    return null;
  }
}

/**
 * Decode a base64 protobuf `PricingData` record.
 * @param {string} base64 Payload from {@link unwrapStreamMessage}.
 * @returns {PricingData}
 * @throws {Error} On truncated input or an unsupported wire type.
 */
export function decodePricingData(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const view = new DataView(bytes.buffer);
  const out = {};
  let pos = 0;

  const readVarint = () => {
    let value = 0;
    let factor = 1;
    let byte;
    do {
      if (pos >= bytes.length) throw new Error('Truncated varint');
      byte = bytes[pos++];
      value += (byte & 0x7f) * factor; // multiply instead of shifting: values exceed 32 bits
      factor *= 128;
    } while (byte & 0x80);
    return value;
  };

  while (pos < bytes.length) {
    const key = readVarint();
    const field = Math.floor(key / 8);
    const wireType = key % 8;
    const spec = FIELDS[field];
    switch (wireType) {
      case 0: {
        const value = readVarint();
        if (spec) out[spec[0]] = spec[1] === 'sint64' ? zigzag(value) : value;
        break;
      }
      case 1:
        if (spec) out[spec[0]] = view.getFloat64(pos, true);
        pos += 8;
        break;
      case 2: {
        const length = readVarint();
        if (spec) out[spec[0]] = textDecoder.decode(bytes.subarray(pos, pos + length));
        pos += length;
        break;
      }
      case 5:
        if (spec) out[spec[0]] = view.getFloat32(pos, true);
        pos += 4;
        break;
      default:
        throw new Error(`Unsupported protobuf wire type ${wireType}`);
    }
  }
  return out;
}

/**
 * Decode a zigzag-encoded signed integer (protobuf `sint64`).
 * @param {number} n Raw varint value.
 * @returns {number}
 */
function zigzag(n) {
  return n % 2 === 0 ? n / 2 : -(n + 1) / 2;
}
