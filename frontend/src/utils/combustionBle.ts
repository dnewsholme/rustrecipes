export interface CombustionPrediction {
  state: number;
  stateLabel: string;
  mode: number;
  type: number;
  setpointC: number | null;
  heatStartC: number | null;
  secondsRemaining: number | null;
  estimatedCoreC: number | null;
}

export interface CombustionFoodSafeStatus {
  state: number;
  stateLabel: string;
  logReduction: number;
  secondsAboveThreshold: number;
  safeSequenceNumber: number | null;
}

export interface LiveProbeSample {
  timestampSec: number;
  coreC: number;
  surfaceC?: number | null;
  ambientC?: number | null;
  targetC?: number | null;
  probeId?: string;
  prediction?: CombustionPrediction | null;
  foodSafe?: CombustionFoodSafeStatus | null;
  batteryOk?: boolean;
  overheatingSensors?: string[];
  probeColor?: string;
  probeNumber?: number;
  probeError?: boolean;
  sessionId?: number | null;
  samplePeriodMs?: number | null;
  rawSensorsC?: number[] | null;
  seq?: number;
  anyHighLowAlarming?: boolean;
}

export const COMBUSTION_DEVICE_INFO_SERVICE_UUID = 0x180a;
export const COMBUSTION_SERIAL_CHAR_UUID = 0x2a25;
export const COMBUSTION_HW_REV_CHAR_UUID = 0x2a27;
export const COMBUSTION_FW_REV_CHAR_UUID = 0x2a26;

export const COMBUSTION_COMPANY_ID = 0x09c7;
export const COMBUSTION_PRODUCT_PROBE = 0x01;
export const COMBUSTION_PRODUCT_REPEATER = 0x02;
export const COMBUSTION_PRODUCT_GRILL_GAUGE = 0x03;
export const COMBUSTION_PRODUCT_DISPLAY = 0x04;
export const COMBUSTION_PRODUCT_BOOSTER = 0x05;
export const COMBUSTION_PRODUCT_ENGINE = 0x06;
export const COMBUSTION_SERVICE_UUID = '00000100-caab-3792-3d44-97ae51c1407a';
export const COMBUSTION_PROBE_STATUS_CHAR_UUID = '00000101-caab-3792-3d44-97ae51c1407a';
export const COMBUSTION_UART_SERVICE_UUID = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
export const COMBUSTION_UART_RX_CHAR_UUID = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
export const COMBUSTION_UART_TX_CHAR_UUID = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';
export const MEATNET_MSG_SILENCE_ALARMS = 0x0c;

export const SAFECOOK_SIMPLIFIED_PRODUCTS: Array<{ id: number; label: string }> = [
  { id: 0, label: 'Default / Off' },
  { id: 1, label: 'Any Poultry' },
  { id: 2, label: 'Beef Cuts' },
  { id: 3, label: 'Pork Cuts' },
  { id: 4, label: 'Veal Cuts' },
  { id: 5, label: 'Lamb Cuts' },
  { id: 6, label: 'Ground Meats' },
];

/** CRC-16-CCITT (polynomial 0x1021, initial value 0xFFFF). */
export function crc16Ccitt(data: Uint8Array): number {
  let crc = 0xffff;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i] << 8;
    for (let b = 0; b < 8; b++) {
      if (crc & 0x8000) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc;
}

/**
 * Frames a Combustion UART request message:
 * [0xCA, 0xFE, crcLo, crcHi, msgType, length, ...payload]
 */
export function buildUartRequest(msgType: number, payload: Uint8Array): Uint8Array {
  const crcInput = new Uint8Array(2 + payload.length);
  crcInput[0] = msgType & 0xff;
  crcInput[1] = payload.length & 0xff;
  crcInput.set(payload, 2);
  const crc = crc16Ccitt(crcInput);

  const frame = new Uint8Array(6 + payload.length);
  frame[0] = 0xca;
  frame[1] = 0xfe;
  frame[2] = crc & 0xff;
  frame[3] = (crc >> 8) & 0xff;
  frame.set(crcInput, 4);
  return frame;
}

/**
 * Set Prediction (0x05):
 * 16-bit LE packed payload: bits 0..9 = setpoint (tempC * 10), bits 10..11 = mode (0=Off, 1=Removal, 2=Removal & Resting).
 */
export function buildSetPredictionCommand(targetC: number, mode: 0 | 1 | 2): Uint8Array {
  const rawSetpoint = Math.max(0, Math.min(1023, Math.round(targetC * 10)));
  const packed = (rawSetpoint & 0x3ff) | ((mode & 0x3) << 10);
  const payload = new Uint8Array([packed & 0xff, (packed >> 8) & 0xff]);
  return buildUartRequest(0x05, payload);
}

/**
 * Configure Food Safe / SafeCook (0x07) using Simplified mode (0).
 * 10-byte LE packed payload: bits 0..2 = mode (0), bits 3..12 = product enum.
 */
export function buildConfigureFoodSafeCommand(productId: number): Uint8Array {
  const payload = new Uint8Array(10);
  const packedHeader = (productId & 0x3ff) << 3;
  payload[0] = packedHeader & 0xff;
  payload[1] = (packedHeader >> 8) & 0xff;
  return buildUartRequest(0x07, payload);
}

/** Reset Food Safe / SafeCook calculations (0x08). */
export function buildResetFoodSafeCommand(): Uint8Array {
  return buildUartRequest(0x08, new Uint8Array(0));
}

/**
 * Frames a Combustion MeatNet Node UART request message (for Booster / Display / Repeater):
 * [0xCA, 0xFE, crcLo, crcHi, msgType, reqId(4 LE), payloadLen, serial(4 LE), ...innerPayload]
 */
export function buildMeatNetNodeRequest(
  msgType: number,
  probeSerialHex: string,
  innerPayload: Uint8Array,
  requestId?: number
): Uint8Array {
  const serialNum = parseInt(probeSerialHex.replace(/^0x/i, ''), 16) >>> 0;
  const reqId = (requestId ?? Math.floor(Math.random() * 0xffffffff)) >>> 0;
  const outgoingPayloadLen = 4 + innerPayload.length;
  const crcInput = new Uint8Array(6 + outgoingPayloadLen);
  const crcView = new DataView(crcInput.buffer);
  crcInput[0] = msgType & 0xff;
  crcView.setUint32(1, reqId, true);
  crcInput[5] = outgoingPayloadLen & 0xff;
  crcView.setUint32(6, serialNum, true);
  crcInput.set(innerPayload, 10);
  const crc = crc16Ccitt(crcInput);

  const frame = new Uint8Array(4 + crcInput.length);
  frame[0] = 0xca;
  frame[1] = 0xfe;
  frame[2] = crc & 0xff;
  frame[3] = (crc >> 8) & 0xff;
  frame.set(crcInput, 4);
  return frame;
}

/** MeatNet Set Prediction (0x05) tunneled through a Booster or Display. */
export function buildMeatNetSetPredictionCommand(
  probeSerialHex: string,
  targetC: number,
  mode: 0 | 1 | 2,
  requestId?: number
): Uint8Array {
  const rawSetpoint = Math.max(0, Math.min(1023, Math.round(targetC * 10)));
  const packed = (rawSetpoint & 0x3ff) | ((mode & 0x3) << 10);
  const inner = new Uint8Array([packed & 0xff, (packed >> 8) & 0xff]);
  return buildMeatNetNodeRequest(0x05, probeSerialHex, inner, requestId);
}

/** MeatNet Configure Food Safe / SafeCook (0x07) tunneled through a Booster or Display. */
export function buildMeatNetConfigureFoodSafeCommand(
  probeSerialHex: string,
  productId: number,
  requestId?: number
): Uint8Array {
  const inner = new Uint8Array(10);
  const packedHeader = (productId & 0x3ff) << 3;
  inner[0] = packedHeader & 0xff;
  inner[1] = (packedHeader >> 8) & 0xff;
  return buildMeatNetNodeRequest(0x07, probeSerialHex, inner, requestId);
}

/** MeatNet Reset Food Safe / SafeCook (0x08) tunneled through a Booster or Display. */
export function buildMeatNetResetFoodSafeCommand(
  probeSerialHex: string,
  requestId?: number
): Uint8Array {
  return buildMeatNetNodeRequest(0x08, probeSerialHex, new Uint8Array(0), requestId);
}

/**
 * Builds a MeatNet NodeSilenceAlarmsRequest (0x0C) with exact 16-byte payload
 * per Combustion Android SDK:
 * [global(1), productType(1), probeSerialLE(4), nodeSerialUtf8(10)]
 */
export function buildMeatNetSilenceAlarmsRequest(opts?: {
  global?: boolean;
  probeSerialHex?: string;
  requestId?: number;
}): Uint8Array {
  const isGlobal = opts?.global ?? !opts?.probeSerialHex;
  const payload = new Uint8Array(16);
  payload[0] = isGlobal ? 1 : 0;
  payload[1] = isGlobal ? 0 : COMBUSTION_PRODUCT_PROBE;
  if (!isGlobal && opts?.probeSerialHex) {
    const serialNum = parseInt(opts.probeSerialHex.replace(/^0x/i, ''), 16) >>> 0;
    const view = new DataView(payload.buffer);
    view.setUint32(2, serialNum, true);
  }
  const reqId = (opts?.requestId ?? Math.floor(Math.random() * 0xffffffff)) >>> 0;
  const crcInput = new Uint8Array(6 + payload.length);
  const crcView = new DataView(crcInput.buffer);
  crcInput[0] = MEATNET_MSG_SILENCE_ALARMS;
  crcView.setUint32(1, reqId, true);
  crcInput[5] = payload.length;
  crcInput.set(payload, 6);
  const crc = crc16Ccitt(crcInput);
  const frame = new Uint8Array(4 + crcInput.length);
  frame[0] = 0xca;
  frame[1] = 0xfe;
  frame[2] = crc & 0xff;
  frame[3] = (crc >> 8) & 0xff;
  frame.set(crcInput, 4);
  return frame;
}

/**
 * Returns true if the UART TX DataView contains a valid CRC-checked MeatNet
 * NodeSilenceAlarmsRequest (0x0C) or direct Probe SilenceProbeAlarmsRequest (0x0C, 6 bytes).
 */
export function isSilenceAlarmsUartFrame(view: DataView): boolean {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  let pos = 0;
  while (pos + 6 <= bytes.length) {
    if (bytes[pos] !== 0xca || bytes[pos + 1] !== 0xfe) break;
    const typeRaw = bytes[pos + 4];
    const isResponse = (typeRaw & 0x80) !== 0;
    if (isResponse) {
      if (pos + 15 > bytes.length) break;
      const len = bytes[pos + 14];
      if (pos + 15 + len > bytes.length) break;
      pos += 15 + len;
      continue;
    }
    if (typeRaw === MEATNET_MSG_SILENCE_ALARMS && bytes[pos + 5] === 0) {
      const expectedCrc = bytes[pos + 2] | (bytes[pos + 3] << 8);
      if (crc16Ccitt(bytes.subarray(pos + 4, pos + 6)) === expectedCrc) {
        return true;
      }
    }
    if (pos + 10 > bytes.length) break;
    const len = bytes[pos + 9];
    if (pos + 10 + len > bytes.length) break;
    const expectedCrc = bytes[pos + 2] | (bytes[pos + 3] << 8);
    if (crc16Ccitt(bytes.subarray(pos + 4, pos + 10 + len)) !== expectedCrc) break;
    if (typeRaw === MEATNET_MSG_SILENCE_ALARMS && len >= 16) {
      return true;
    }
    pos += 10 + len;
  }
  return false;
}

export interface ParsedMeatNetMessage {
  kind: 'request' | 'response';
  msgType: number;
  requestId: number;
  success?: boolean;
  payload: Uint8Array;
}

/**
 * Parses one or more concatenated Combustion MeatNet Node UART messages (NodeRequest / NodeResponse)
 * from a Nordic UART TX (6e400003) notification DataView.
 */
export function parseMeatNetUartMessages(view: DataView): ParsedMeatNetMessage[] {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  const out: ParsedMeatNetMessage[] = [];
  let pos = 0;
  while (pos + 10 <= bytes.length) {
    if (bytes[pos] !== 0xca || bytes[pos + 1] !== 0xfe) {
      break;
    }
    const typeRaw = bytes[pos + 4];
    const isResponse = (typeRaw & 0x80) !== 0;
    if (isResponse) {
      if (pos + 15 > bytes.length) break;
      const len = bytes[pos + 14];
      if (pos + 15 + len > bytes.length) break;
      const reqId = view.getUint32(pos + 5, true);
      out.push({
        kind: 'response',
        msgType: typeRaw & 0x7f,
        requestId: reqId,
        success: bytes[pos + 13] > 0,
        payload: bytes.slice(pos + 15, pos + 15 + len),
      });
      pos += 15 + len;
    } else {
      const len = bytes[pos + 9];
      if (pos + 10 + len > bytes.length) break;
      const reqId = view.getUint32(pos + 5, true);
      out.push({
        kind: 'request',
        msgType: typeRaw,
        requestId: reqId,
        payload: bytes.slice(pos + 10, pos + 10 + len),
      });
      pos += 10 + len;
    }
  }
  return out;
}

/**
 * Decodes a MeatNet NodeProbeStatusRequest (0x45) payload:
 * [serial(4 LE), ProbeStatus(>=30 bytes), hopCount(1), overheating(1)?]
 */
export function decodeMeatNetProbeStatusPayload(
  payload: Uint8Array,
  fallbackName?: string
): { serial: string; sample: LiveProbeSample } | null {
  if (payload.length < 34) return null;
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const serialNum = view.getUint32(0, true);
  const serial = serialNum.toString(16).toUpperCase().padStart(8, '0');
  const statusView = new DataView(payload.buffer, payload.byteOffset + 4, payload.byteLength - 4);
  const sample = decodeCombustionStatusPayload(
    statusView,
    fallbackName || `Probe ${serial}`,
    false
  );
  if (!sample) return null;
  if (payload.length >= 54) {
    const mask = payload[4 + 49] ?? 0;
    const overheatingSensors: string[] = [];
    for (let i = 0; i < 8; i++) {
      if ((mask & (1 << i)) !== 0) overheatingSensors.push(`T${i + 1}`);
    }
    sample.overheatingSensors = overheatingSensors;
  }
  if (payload.length >= 99) {
    let anyAlarming = false;
    for (let i = 0; i < 22; i++) {
      if (((payload[55 + i * 2] ?? 0) & 0x04) !== 0) {
        anyAlarming = true;
        break;
      }
    }
    sample.anyHighLowAlarming = anyAlarming;
  }
  return { serial, sample };
}

/** Read Session Information (0x03): returns { sessionId, samplePeriodMs }. */
export function buildReadSessionInfoCommand(): Uint8Array {
  return buildUartRequest(0x03, new Uint8Array(0));
}

/** Read Logs (0x04): requests historic records in [startSeq, endSeq] inclusive. */
export function buildReadLogsCommand(startSeq: number, endSeq: number): Uint8Array {
  const payload = new Uint8Array(8);
  const view = new DataView(payload.buffer);
  view.setUint32(0, Math.max(0, startSeq >>> 0), true);
  view.setUint32(4, Math.max(0, endSeq >>> 0), true);
  return buildUartRequest(0x04, payload);
}

/**
 * Parses a Combustion UART response frame:
 * [0xCA, 0xFE, crcLo, crcHi, msgType, success, payloadLen, ...payload]
 */
export function parseUartResponseFrame(
  view: DataView
): { msgType: number; success: boolean; payload: Uint8Array } | null {
  if (view.byteLength < 7) return null;
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  if (bytes[0] !== 0xca || bytes[1] !== 0xfe) return null;
  const msgType = bytes[4];
  const success = bytes[5] === 1;
  const len = bytes[6];
  if (bytes.length < 7 + len) return null;
  return {
    msgType,
    success,
    payload: bytes.slice(7, 7 + len),
  };
}

export function decodeReadSessionInfoResponse(
  payload: Uint8Array
): { sessionId: number; samplePeriodMs: number } | null {
  if (payload.length < 6) return null;
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  return {
    sessionId: view.getUint32(0, true),
    samplePeriodMs: view.getUint16(4, true),
  };
}

/**
 * Decodes a Read Log Response (0x04) 24-byte payload:
 * [seq(4), rawTempData(13), predictionLog(7)]
 */
export function decodeReadLogResponse(
  payload: Uint8Array
): { seq: number; coreC: number; surfaceC: number | null; ambientC: number | null; rawSensorsC: number[] } | null {
  if (payload.length < 18) return null;
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const seq = view.getUint32(0, true);
  const sensors = decodeRawSensors(payload, 4);
  if (sensors.length !== 8) return null;
  // Byte 17 (first byte of Prediction Log) encodes Virtual Sensors:
  // bits 0..2 = Core (0..5), bits 3..4 = Surface (0..3 -> T4..T7), bits 5..6 = Ambient (0..3 -> T5..T8)
  const vs = payload[17] ?? 0;
  const coreIdx = Math.min(5, vs & 0x07);
  const surfaceIdx = Math.min(3, (vs >> 3) & 0x03) + 3;
  const ambientIdx = Math.min(3, (vs >> 5) & 0x03) + 4;
  const coreC = sensors[coreIdx];
  const surfaceC = sensors[surfaceIdx] ?? sensors[3];
  const ambientC = sensors[ambientIdx] ?? sensors[7];
  if (!Number.isFinite(coreC) || coreC <= -19 || coreC >= 320) return null;
  return {
    seq,
    coreC,
    surfaceC: Number.isFinite(surfaceC) && surfaceC > -19 && surfaceC < 350 ? surfaceC : null,
    ambientC: Number.isFinite(ambientC) && ambientC > -19 && ambientC < 400 ? ambientC : null,
    rawSensorsC: sensors,
  };
}

/** Reads [minSeq, maxSeq] from the first 8 bytes of a GATT Probe Status notification. */
export function decodeProbeStatusLogRange(view: DataView): { minSeq: number; maxSeq: number } | null {
  if (view.byteLength < 22) return null;
  const minSeq = view.getUint32(0, true);
  const maxSeq = view.getUint32(4, true);
  if (maxSeq < minSeq) return null;
  return { minSeq, maxSeq };
}

export function identifyCombustionDevice(mfgPayload: DataView): {
  type: 'probe' | 'repeater' | 'grill_gauge' | 'display' | 'booster' | 'engine' | 'unknown';
  label: string;
  serial: string | null;
} {
  const bytes = new Uint8Array(mfgPayload.buffer, mfgPayload.byteOffset, mfgPayload.byteLength);
  const productType = bytes[0];
  let serial: string | null = null;
  if (bytes.length >= 5) {
    const num = mfgPayload.getUint32(1, true);
    serial = num.toString(16).toUpperCase().padStart(8, '0');
  }
  switch (productType) {
    case COMBUSTION_PRODUCT_PROBE:
      return { type: 'probe', label: 'Probe', serial };
    case COMBUSTION_PRODUCT_REPEATER:
      return { type: 'repeater', label: 'Repeater', serial };
    case COMBUSTION_PRODUCT_GRILL_GAUGE:
      return { type: 'grill_gauge', label: 'Grill Gauge', serial };
    case COMBUSTION_PRODUCT_DISPLAY:
      return { type: 'display', label: 'Display', serial };
    case COMBUSTION_PRODUCT_BOOSTER:
      return { type: 'booster', label: 'Booster', serial };
    case COMBUSTION_PRODUCT_ENGINE:
      return { type: 'engine', label: 'Engine', serial };
    default:
      return { type: 'unknown', label: `Device (0x${(productType ?? 0).toString(16)})`, serial };
  }
}

/**
 * Decodes Combustion Inc. 13-byte packed raw temperatures (8 x 13-bit values).
 * Formula per Combustion Inc. open BLE spec: temp_c = (raw * 0.05) - 20.0.
 */
export function decodeRawSensors(bytes: Uint8Array, offset = 0): number[] {
  if (bytes.length < offset + 13) return [];
  const sensors: number[] = [];
  for (let i = 0; i < 8; i++) {
    const bitStart = i * 13;
    const byteIdx = offset + Math.floor(bitStart / 8);
    const bitOffset = bitStart % 8;
    const chunk =
      ((bytes[byteIdx] ?? 0) |
        ((bytes[byteIdx + 1] ?? 0) << 8) |
        ((bytes[byteIdx + 2] ?? 0) << 16)) >>>
      bitOffset;
    const raw = chunk & 0x1fff;
    const tempC = raw * 0.05 - 20.0;
    sensors.push(Math.round(tempC * 100) / 100);
  }
  return sensors;
}

export function bytesToHex(view: DataView): string {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, Math.min(view.byteLength, 32));
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

const PREDICTION_STATE_LABELS: Record<number, string> = {
  0: 'Not inserted',
  1: 'Inserted',
  2: 'Cooking',
  3: 'Predicting',
  4: 'Removal done',
  5: 'Reserved',
  15: 'Unknown',
};

/**
 * Decodes Combustion Inc.'s 7-byte (56-bit) packed prediction status block.
 */
export function decodePredictionStatus(
  bytes: Uint8Array,
  offset: number
): CombustionPrediction | null {
  if (bytes.length < offset + 7) return null;
  let val = 0n;
  for (let i = 0; i < 7; i++) {
    val |= BigInt(bytes[offset + i] ?? 0) << BigInt(i * 8);
  }
  const state = Number(val & 0xfn);
  const mode = Number((val >> 4n) & 0x3n);
  const type = Number((val >> 6n) & 0x3n);
  const setpointRaw = Number((val >> 8n) & 0x3ffn);
  const heatStartRaw = Number((val >> 18n) & 0x3ffn);
  const secondsRaw = Number((val >> 28n) & 0x1ffffn);
  const estimatedCoreRaw = Number((val >> 45n) & 0x7ffn);

  const setpointC = setpointRaw > 0 && setpointRaw < 0x3ff ? Math.round(setpointRaw) / 10 : null;
  const heatStartC = heatStartRaw > 0 && heatStartRaw < 0x3ff ? Math.round(heatStartRaw) / 10 : null;
  const secondsRemaining =
    secondsRaw < 0x1ffff && mode !== 0 ? secondsRaw : null;
  const estimatedCoreC =
    estimatedCoreRaw > 0 && estimatedCoreRaw < 0x7ff
      ? Math.round(estimatedCoreRaw - 200) / 10
      : null;

  return {
    state,
    stateLabel: PREDICTION_STATE_LABELS[state] ?? `State ${state}`,
    mode,
    type,
    setpointC,
    heatStartC,
    secondsRemaining,
    estimatedCoreC,
  };
}

const FOOD_SAFE_STATE_LABELS: Record<number, string> = {
  0: 'Not Safe',
  1: 'Safe',
  2: 'Safety Impossible',
};

/**
 * Decodes Combustion Inc.'s 8-byte (64-bit) packed Food Safe (SafeCook) Status block.
 * Located at offset 40 in GATT Probe Status notifications.
 */
export function decodeFoodSafeStatus(
  bytes: Uint8Array,
  offset: number
): CombustionFoodSafeStatus | null {
  if (bytes.length < offset + 8) return null;
  let val = 0n;
  for (let i = 0; i < 8; i++) {
    val |= BigInt(bytes[offset + i] ?? 0) << BigInt(i * 8);
  }
  const state = Number(val & 0x7n);
  const logReductionRaw = Number((val >> 3n) & 0xffn);
  const secondsAboveThreshold = Number((val >> 11n) & 0xffffn);
  const seqNum = Number((val >> 27n) & 0xffffffffn);
  return {
    state,
    stateLabel: FOOD_SAFE_STATE_LABELS[state] ?? `State ${state}`,
    logReduction: Math.round(logReductionRaw) / 10,
    secondsAboveThreshold,
    safeSequenceNumber: state === 1 && seqNum > 0 ? seqNum : null,
  };
}

export function formatPredictionDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs.toString().padStart(2, '0')}s`;
  return `${secs}s`;
}

/**
 * Decodes a Combustion Inc. probe BLE status notification (GATT) or
 * manufacturer data advertisement payload (0x09C7).
 */
export function decodeCombustionStatusPayload(
  view: DataView,
  probeId = 'ble-probe',
  forceAdv?: boolean
): LiveProbeSample | null {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  if (bytes.length < 18) return null;

  // Advertisement manufacturer data: [productType(1), serial(4), rawTemps(13), modeId(1), vs(1), pred(7)?]
  // GATT probe status notification:  [minSeq(4), maxSeq(4), rawTemps(13), modeId(1), vs(1), pred(7)]
  const isAdv = forceAdv ?? (bytes.length >= 20 && bytes[0] === 0x01 && bytes.length < 28);
  const candidateOffsets = isAdv ? [5, 8] : [8, 5];

  for (const tempOffset of candidateOffsets) {
    if (bytes.length < tempOffset + 13) continue;
    const sensors = decodeRawSensors(bytes, tempOffset);
    if (sensors.length !== 8) continue;

    // Mode and ID byte (offset + 13):
    // bits 0..1 = Mode (0=Normal, 1=Instant Read, 2=Reserved, 3=Error)
    // bits 2..4 = Color ID (0=Yellow, 1=Grey)
    // bits 5..7 = Probe # (0..7 -> IDs 1..8)
    const modeByte = bytes[tempOffset + 13] ?? 0;
    const probeMode = modeByte & 0x03;
    const colorId = (modeByte >> 2) & 0x07;
    const probeColor = colorId === 0 ? 'Yellow' : colorId === 1 ? 'Grey' : `Color ${colorId}`;
    const probeNumber = ((modeByte >> 5) & 0x07) + 1;
    const probeError = probeMode === 3;

    // Instant Read mode: ONLY T1 (sensors[0]) has the reading; T2–T8 are 0 (-20.0°C).
    if (probeMode === 1) {
      const instantC = sensors[0];
      if (Number.isFinite(instantC) && instantC > -19 && instantC < 320) {
        return {
          timestampSec: Date.now() / 1000,
          coreC: instantC,
          surfaceC: null,
          ambientC: null,
          probeId,
          prediction: {
            state: 1,
            stateLabel: 'Instant Read',
            mode: 0,
            type: 0,
            setpointC: null,
            heatStartC: null,
            secondsRemaining: null,
            estimatedCoreC: null,
          },
          rawSensorsC: [instantC],
        };
      }
      continue;
    }

    // Battery Status and Virtual Sensors byte (offset + 14):
    // bit 0 = Battery status; bits 1..3 = Core (0..5); bits 4..5 = Surface (0..3 -> T4..T7); bits 6..7 = Ambient (0..3 -> T5..T8)
    const vsByte = bytes[tempOffset + 14] ?? 0;
    const batteryOk = (vsByte & 0x01) === 0;
    const coreIdx = Math.min(5, (vsByte >> 1) & 0x07);
    const surfaceIdx = Math.min(3, (vsByte >> 4) & 0x03) + 3;
    const ambientIdx = Math.min(3, (vsByte >> 6) & 0x03) + 4;
    const coreC = sensors[coreIdx];
    const surfaceC = sensors[surfaceIdx] ?? sensors[3];
    const ambientC = sensors[ambientIdx] ?? sensors[7];
    if (Number.isFinite(coreC) && coreC > -19 && coreC < 320) {
      const prediction = decodePredictionStatus(bytes, tempOffset + 15);
      const seq = tempOffset === 8 && bytes.length >= 8 ? view.getUint32(4, true) : undefined;
      const foodSafe = tempOffset === 8 && bytes.length >= 48 ? decodeFoodSafeStatus(bytes, 40) : null;
      const overheatOffset = tempOffset === 8 ? 48 : 21;
      const overheatingSensors: string[] = [];
      if (bytes.length > overheatOffset) {
        const mask = bytes[overheatOffset] ?? 0;
        for (let i = 0; i < 8; i++) {
          if ((mask & (1 << i)) !== 0) overheatingSensors.push(`T${i + 1}`);
        }
      }
      const sessionId =
        tempOffset === 8 && bytes.length >= 98 ? view.getUint32(94, true) || null : null;
      const samplePeriodMs =
        tempOffset === 8 && bytes.length >= 100 ? view.getUint16(98, true) || null : null;
      let anyHighLowAlarming: boolean | undefined;
      if (tempOffset === 8 && bytes.length >= 94) {
        anyHighLowAlarming = false;
        for (let i = 0; i < 22; i++) {
          if (((bytes[50 + i * 2] ?? 0) & 0x04) !== 0) {
            anyHighLowAlarming = true;
            break;
          }
        }
      }
      return {
        timestampSec: Date.now() / 1000,
        coreC,
        surfaceC: Number.isFinite(surfaceC) && surfaceC > -19 && surfaceC < 350 ? surfaceC : null,
        ambientC: Number.isFinite(ambientC) && ambientC > -19 && ambientC < 400 ? ambientC : null,
        probeId,
        prediction,
        batteryOk,
        overheatingSensors,
        probeColor,
        probeNumber,
        probeError,
        ...(anyHighLowAlarming !== undefined ? { anyHighLowAlarming } : {}),
        ...(sessionId != null ? { sessionId } : {}),
        ...(samplePeriodMs != null ? { samplePeriodMs } : {}),
        ...(foodSafe ? { foodSafe } : {}),
        rawSensorsC: sensors,
        ...(seq != null ? { seq } : {}),
      };
    }
  }
  return null;
}

export function isWebBluetoothSupported(): boolean {
  return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
}

export function readingsToCombustionCsv(samples: LiveProbeSample[]): string {
  const header =
    'Timestamp,SessionID,SequenceNumber,T1,T2,T3,T4,T5,T6,T7,T8,VirtualCoreTemperature,VirtualSurfaceTemperature,VirtualAmbientTemperature';
  if (samples.length === 0) {
    return `${header}\n`;
  }
  const baseTs = samples[0].timestampSec;
  const lines = [header];
  samples.forEach((s, idx) => {
    const rel = Math.max(0, s.timestampSec - baseTs).toFixed(1);
    const rawCols = Array.from({ length: 8 }, (_, i) => {
      const v = s.rawSensorsC?.[i];
      return v != null && Number.isFinite(v) ? v.toFixed(2) : '';
    });
    const core = s.coreC.toFixed(2);
    const surface = s.surfaceC != null ? s.surfaceC.toFixed(2) : '';
    const ambient = s.ambientC != null ? s.ambientC.toFixed(2) : '';
    lines.push(`${rel},live,${idx},${rawCols.join(',')},${core},${surface},${ambient}`);
  });
  return `${lines.join('\n')}\n`;
}

export function formatTemp(tempC: number | null | undefined, unit: 'c' | 'f'): string {
  if (tempC == null || !Number.isFinite(tempC)) return '—';
  const val = unit === 'f' ? (tempC * 9) / 5 + 32 : tempC;
  return `${val.toFixed(1)}°${unit.toUpperCase()}`;
}

export type ResolvedRecipeTargetTemp = {
  tempC: number;
  source: 'pull' | 'cook' | 'heuristic';
};

/**
 * Resolves the target temperature (°C) to send to a Combustion probe for a recipe.
 * Priority: explicit `pull_temp_c` → explicit `desired_cook_temp_c` → title heuristic.
 */
export function resolveRecipeTargetTempC(recipe: {
  title: string;
  pull_temp_c?: number | null;
  desired_cook_temp_c?: number | null;
}): ResolvedRecipeTargetTemp | null {
  if (
    recipe.pull_temp_c != null &&
    Number.isFinite(recipe.pull_temp_c) &&
    recipe.pull_temp_c > 0
  ) {
    return { tempC: recipe.pull_temp_c, source: 'pull' };
  }
  if (
    recipe.desired_cook_temp_c != null &&
    Number.isFinite(recipe.desired_cook_temp_c) &&
    recipe.desired_cook_temp_c > 0
  ) {
    return { tempC: recipe.desired_cook_temp_c, source: 'cook' };
  }
  const t = recipe.title.toLowerCase();
  if (/brisket|pulled pork|pork shoulder|boston butt|chuck roast/.test(t)) {
    return { tempC: 94, source: 'heuristic' };
  }
  if (/chicken|turkey|poultry|duck|hen/.test(t)) {
    return { tempC: 74, source: 'heuristic' };
  }
  if (/pork|chop|tenderloin|loin/.test(t)) {
    return { tempC: 58, source: 'heuristic' };
  }
  if (/salmon|fish|trout|cod|tuna/.test(t)) {
    return { tempC: 52, source: 'heuristic' };
  }
  if (/steak|ribeye|sirloin|strip|filet|beef|lamb|prime rib|roast/.test(t)) {
    return { tempC: 49, source: 'heuristic' };
  }
  return null;
}

function matchSafeCookProteinText(text: string): number | null {
  // Poultry checked before ground meats so ground turkey / chicken meatballs get 7-log poultry SafeCook.
  if (
    /\b(chicken|turkey|duck|goose|quail|pheasant|poultry|cornish hen|drumstick|drumsticks|chicken breast|chicken thigh|rotisserie|spatchcock)\b/i.test(
      text
    )
  ) {
    return 1;
  }
  if (
    /\b(ground\s+(beef|pork|lamb|veal|meat)|minced?\s+(beef|pork|lamb|veal|meat)|beef\s+mince|pork\s+mince|lamb\s+mince|burger|burgers|patty|patties|meatball|meatballs|meatloaf|sausage|sausages|kofta|keema|bolognese)\b/i.test(
      text
    )
  ) {
    return 6;
  }
  if (/\b(veal|ossobuco|osso buco|scaloppine)\b/i.test(text)) {
    return 4;
  }
  if (/\b(lamb|mutton)\b/i.test(text)) {
    return 5;
  }
  if (
    /\b(pork|gammon|ham|bacon|pork belly|pulled pork|boston butt|spare rib|spare ribs|baby back|carnitas|char siu|prosciutto|pancetta)\b/i.test(
      text
    )
  ) {
    return 3;
  }
  if (
    /\b(beef|steak|ribeye|rib-eye|sirloin|strip steak|filet mignon|fillet mignon|flank|skirt steak|brisket|prime rib|chuck roast|short rib|short ribs|tri-tip|tritip|picanha|bavette|hanger steak|flat iron|t-bone|porterhouse|wagyu|topside|silverside|rump roast)\b/i.test(
      text
    )
  ) {
    return 2;
  }
  return null;
}

/**
 * Detects the Combustion Inc. SafeCook Simplified product ID for a recipe.
 * Checks title + tags first, then falls back to non-stock/non-broth ingredients.
 * Returns null if no supported meat protein is detected.
 */
export function detectRecipeSafeCookProduct(recipe: {
  title: string;
  tags?: string[];
  ingredients?: string[];
}): number | null {
  const headerText = `${recipe.title} ${(recipe.tags || []).join(' ')}`;
  const fromHeader = matchSafeCookProteinText(headerText);
  if (fromHeader != null) return fromHeader;

  const filteredIngredients = (recipe.ingredients || []).filter(
    (line) =>
      !/\b(stock|broth|bouillon|cube|paste|dripping|drippings|tallow|lard|schmaltz|gelatin|gravy|sauce)\b/i.test(
        line
      )
  );
  if (filteredIngredients.length === 0) return null;
  return matchSafeCookProteinText(filteredIngredients.join(' '));
}
