export interface LiveProbeSample {
  timestampSec: number;
  coreC: number;
  surfaceC?: number | null;
  ambientC?: number | null;
  targetC?: number | null;
  probeId?: string;
}

export const COMBUSTION_COMPANY_ID = 0x09c7;
export const COMBUSTION_SERVICE_UUID = '00000100-caab-3792-3d44-97ae51c1407a';
export const COMBUSTION_PROBE_STATUS_CHAR_UUID = '00000101-caab-3792-3d44-97ae51c1407a';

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

/**
 * Decodes a Combustion Inc. probe BLE status notification / advertisement payload.
 * Layout (probe status): [minSeq(4), maxSeq(4), rawTemps(13), modeId(1), batteryAndVirtualSensors(1), ...]
 */
export function decodeCombustionStatusPayload(view: DataView, probeId = 'ble-probe'): LiveProbeSample | null {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  // Manufacturer data starts directly with productType(1), serial(4), rawTemps(13), modeId(1), vs(1)
  if (bytes.length >= 20) {
    const isAdv = bytes[0] === 0x01;
    const tempOffset = isAdv ? 5 : 8;
    const sensors = decodeRawSensors(bytes, tempOffset);
    if (sensors.length === 8) {
      const vsByte = bytes[tempOffset + 14] ?? 0;
      const coreIdx = Math.min(5, vsByte & 0x07);
      const surfaceIdx = Math.min(3, (vsByte >> 3) & 0x03) + 3;
      const ambientIdx = Math.min(3, (vsByte >> 5) & 0x03) + 4;
      const coreC = sensors[coreIdx];
      if (Number.isFinite(coreC) && coreC > -19 && coreC < 320) {
        return {
          timestampSec: Date.now() / 1000,
          coreC,
          surfaceC: sensors[surfaceIdx] ?? sensors[3],
          ambientC: sensors[ambientIdx] ?? sensors[7],
          probeId,
        };
      }
    }
  }
  return null;
}

export function isWebBluetoothSupported(): boolean {
  return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
}

export function readingsToCombustionCsv(samples: LiveProbeSample[]): string {
  if (samples.length === 0) {
    return 'Timestamp,SessionID,SequenceNumber,VirtualCoreTemperature,VirtualSurfaceTemperature,VirtualAmbientTemperature\n';
  }
  const baseTs = samples[0].timestampSec;
  const lines = [
    'Timestamp,SessionID,SequenceNumber,VirtualCoreTemperature,VirtualSurfaceTemperature,VirtualAmbientTemperature',
  ];
  samples.forEach((s, idx) => {
    const rel = Math.max(0, s.timestampSec - baseTs).toFixed(1);
    const core = s.coreC.toFixed(2);
    const surface = s.surfaceC != null ? s.surfaceC.toFixed(2) : '';
    const ambient = s.ambientC != null ? s.ambientC.toFixed(2) : '';
    lines.push(`${rel},live,${idx},${core},${surface},${ambient}`);
  });
  return `${lines.join('\n')}\n`;
}

export function formatTemp(tempC: number | null | undefined, unit: 'c' | 'f'): string {
  if (tempC == null || !Number.isFinite(tempC)) return '—';
  const val = unit === 'f' ? (tempC * 9) / 5 + 32 : tempC;
  return `${val.toFixed(1)}°${unit.toUpperCase()}`;
}
