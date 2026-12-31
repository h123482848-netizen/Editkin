import { access, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import type { DjiLensCalibration, MediaSphericalMetadata, SphericalStereoMode } from "../domain/spherical360";
import { assertLocalMediaPath } from "../shared/localMediaPath";

export interface IsoBox {
  type: string;
  offset: number;
  size: number;
  headerSize: number;
}

export interface DjiImuSample {
  frameIndex: number;
  quaternion: [number, number, number, number]; // [w, x, y, z]
  pitchDegrees: number;
  rollDegrees: number;
}

export interface DjiCamdMetadata {
  schemaFile?: string;
  serialNumber?: string;
  firmwareVersion?: string;
  cameraModel?: string;
  colorMode?: "default" | "dlog_m" | "hlg";
  lenses?: [DjiLensCalibration, DjiLensCalibration];
  hasImuTelemetry: boolean;
  imuSampleCount: number;
}

export interface SphericalContainerInspection {
  spherical?: MediaSphericalMetadata;
  cameraModel?: string;
  firmwareVersion?: string;
  djiColorMode?: "default" | "dlog_m" | "hlg";
  hasCamdBox: boolean;
  hasImuTelemetry: boolean;
  companionLrfUri?: string;
}

const SPATIAL_MEDIA_V1_UUID = Buffer.from("ffcc8263f8554a938814587a02521f5e", "hex");
const MAX_CAMD_HEADER_BYTES = 256 * 1024;
const MAX_MOOV_INSPECT_BYTES = 16 * 1024 * 1024;

interface ProtoField {
  fieldNumber: number;
  wireType: number;
  varint?: bigint;
  fixed32?: number;
  fixed64?: bigint;
  bytes?: Uint8Array;
}

function readVarint(buf: Uint8Array, start: number): { value: bigint; next: number } | undefined {
  let result = 0n;
  let shift = 0n;
  let offset = start;
  while (offset < buf.length && shift <= 63n) {
    const byte = buf[offset]!;
    result |= BigInt(byte & 0x7f) << shift;
    offset += 1;
    if ((byte & 0x80) === 0) return { value: result, next: offset };
    shift += 7n;
  }
  return undefined;
}

export function decodeProtobufFields(buf: Uint8Array): ProtoField[] {
  const fields: ProtoField[] = [];
  let offset = 0;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  while (offset < buf.length) {
    const tag = readVarint(buf, offset);
    if (!tag) break;
    offset = tag.next;
    const fieldNumber = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 7n);
    if (!Number.isSafeInteger(fieldNumber) || fieldNumber <= 0) break;
    if (wireType === 0) {
      const value = readVarint(buf, offset);
      if (!value) break;
      fields.push({ fieldNumber, wireType, varint: value.value });
      offset = value.next;
    } else if (wireType === 1) {
      if (offset + 8 > buf.length) break;
      fields.push({ fieldNumber, wireType, fixed64: view.getBigUint64(offset, true) });
      offset += 8;
    } else if (wireType === 2) {
      const len = readVarint(buf, offset);
      if (!len) break;
      const byteLength = Number(len.value);
      offset = len.next;
      if (!Number.isSafeInteger(byteLength) || byteLength < 0 || offset + byteLength > buf.length) break;
      fields.push({ fieldNumber, wireType, bytes: buf.subarray(offset, offset + byteLength) });
      offset += byteLength;
    } else if (wireType === 5) {
      if (offset + 4 > buf.length) break;
      fields.push({ fieldNumber, wireType, fixed32: view.getUint32(offset, true) });
      offset += 4;
    } else {
      break;
    }
  }
  return fields;
}

function fixed32ToFloat(value: number): number {
  const buf = new ArrayBuffer(4);
  const view = new DataView(buf);
  view.setUint32(0, value >>> 0, true);
  return view.getFloat32(0, true);
}

function readPackedFloats(bytes: Uint8Array): number[] {
  const count = Math.floor(bytes.byteLength / 4);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const values: number[] = [];
  for (let i = 0; i < count; i += 1) {
    values.push(view.getFloat32(i * 4, true));
  }
  return values;
}

function utf8Text(bytes: Uint8Array | undefined): string | undefined {
  if (!bytes || bytes.length === 0) return undefined;
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8").replace(/\0+$/, "").trim();
  return text || undefined;
}

function firstField(fields: ProtoField[], fieldNumber: number): ProtoField | undefined {
  return fields.find((field) => field.fieldNumber === fieldNumber);
}

function parseQuaternionMessage(bytes: Uint8Array): [number, number, number, number] | undefined {
  const fields = decodeProtobufFields(bytes);
  const w = firstField(fields, 1)?.fixed32;
  const x = firstField(fields, 2)?.fixed32;
  const y = firstField(fields, 3)?.fixed32;
  const z = firstField(fields, 4)?.fixed32;
  if (w === undefined || x === undefined || y === undefined || z === undefined) return undefined;
  const q: [number, number, number, number] = [fixed32ToFloat(w), fixed32ToFloat(x), fixed32ToFloat(y), fixed32ToFloat(z)];
  const norm = Math.hypot(q[0], q[1], q[2], q[3]);
  if (!q.every(Number.isFinite) || norm < 0.01) return undefined;
  return [q[0] / norm, q[1] / norm, q[2] / norm, q[3] / norm];
}

function parseDewarpParams(bytes: Uint8Array): DjiLensCalibration | undefined {
  const fields = decodeProtobufFields(bytes);
  const f = (num: number): number | undefined => {
    const field = firstField(fields, num);
    if (!field) return undefined;
    if (field.wireType === 5 && field.fixed32 !== undefined) return fixed32ToFloat(field.fixed32);
    if (field.wireType === 0 && field.varint !== undefined) return Number(field.varint);
    return undefined;
  };
  const fx = f(1);
  const fy = f(2);
  const cx = f(3);
  const cy = f(4);
  const k1 = f(5);
  const k2 = f(6);
  const k3 = f(7);
  const k4 = f(8);
  if (fx === undefined || fy === undefined || cx === undefined || cy === undefined
    || k1 === undefined || k2 === undefined || k3 === undefined || k4 === undefined
    || !Number.isFinite(fx) || !Number.isFinite(fy) || fx <= 10 || fy <= 10) {
    return undefined;
  }
  const width = f(10) ?? 3840;
  const height = f(11) ?? 3840;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return undefined;
  const yawDegrees = f(12) ?? 0;
  const pitchDegrees = f(13) ?? 90;
  const rollDegrees = f(14) ?? 0;
  const k5 = f(15) ?? 0;
  let p1: number | undefined;
  let p2: number | undefined;
  const tangentialField = firstField(fields, 20);
  if (tangentialField?.bytes && tangentialField.bytes.byteLength >= 8) {
    const packed = readPackedFloats(tangentialField.bytes);
    if (packed.length >= 2 && Number.isFinite(packed[0]) && Number.isFinite(packed[1])) {
      p1 = packed[0];
      p2 = packed[1];
    }
  }
  let extrinsicQuaternion: [number, number, number, number] | undefined;
  const quatMsgField = firstField(fields, 28);
  if (quatMsgField?.bytes) extrinsicQuaternion = parseQuaternionMessage(quatMsgField.bytes);
  if (!extrinsicQuaternion) {
    const packedQuatField = firstField(fields, 21);
    if (packedQuatField?.bytes && packedQuatField.bytes.byteLength >= 16) {
      const q = readPackedFloats(packedQuatField.bytes);
      const norm = Math.hypot(q[0] ?? 0, q[1] ?? 0, q[2] ?? 0, q[3] ?? 0);
      if (norm > 0.01 && q.slice(0, 4).every(Number.isFinite)) {
        extrinsicQuaternion = [q[0]! / norm, q[1]! / norm, q[2]! / norm, q[3]! / norm];
      }
    }
  }
  return {
    fx, fy, cx, cy, k1, k2, k3, k4,
    ...(Number.isFinite(k5) && k5 !== 0 ? { k5 } : {}),
    ...(p1 !== undefined && p2 !== undefined ? { p1, p2 } : {}),
    width, height, yawDegrees, pitchDegrees, rollDegrees,
    ...(extrinsicQuaternion ? { extrinsicQuaternion } : {}),
  };
}

function extractTwoCalibratedLenses(streamMetaBytes: Uint8Array): [DjiLensCalibration, DjiLensCalibration] | undefined {
  const streamFields = decodeProtobufFields(streamMetaBytes);
  const candidateContainerNumbers = [6, 5];
  const tryContainer = (bytes: Uint8Array): [DjiLensCalibration, DjiLensCalibration] | undefined => {
    const slotFields = decodeProtobufFields(bytes).filter((field) => field.wireType === 2 && field.bytes);
    const parsed: DjiLensCalibration[] = [];
    for (const slot of slotFields) {
      const lens = parseDewarpParams(slot.bytes!);
      if (lens) parsed.push(lens);
      if (parsed.length === 2) return [parsed[0]!, parsed[1]!];
    }
    return undefined;
  };
  for (const fieldNum of candidateContainerNumbers) {
    const field = firstField(streamFields, fieldNum);
    if (field?.wireType === 2 && field.bytes) {
      const pair = tryContainer(field.bytes);
      if (pair) return pair;
    }
  }
  for (const field of streamFields) {
    if (field.wireType !== 2 || !field.bytes || candidateContainerNumbers.includes(field.fieldNumber)) continue;
    const pair = tryContainer(field.bytes);
    if (pair) return pair;
  }
  return undefined;
}

function extractColorMode(streamMetaBytes: Uint8Array): "default" | "dlog_m" | "hlg" | undefined {
  const streamFields = decodeProtobufFields(streamMetaBytes);
  const cameraStreamMeta = firstField(streamFields, 2)?.bytes;
  if (!cameraStreamMeta) return undefined;
  const camFields = decodeProtobufFields(cameraStreamMeta);
  const colorModeMsg = firstField(camFields, 4)?.bytes;
  if (!colorModeMsg) return undefined;
  const colorModeVal = firstField(decodeProtobufFields(colorModeMsg), 1)?.varint;
  if (colorModeVal === undefined) return undefined;
  const code = Number(colorModeVal);
  if (code === 19 || code === 1) return "dlog_m";
  if (code === 2 || code === 6) return "hlg";
  if (code === 0) return "default";
  return undefined;
}

function extractImuQuatFromFrameMeta(frameMetaBytes: Uint8Array): [number, number, number, number] | undefined {
  const frameFields = decodeProtobufFields(frameMetaBytes);
  const imuMeta = firstField(frameFields, 3)?.bytes;
  if (!imuMeta) return undefined;
  const imuFields = decodeProtobufFields(imuMeta);
  const attitudeAfterFusion = firstField(imuFields, 2)?.bytes;
  if (!attitudeAfterFusion) return undefined;
  const currentFrame = firstField(decodeProtobufFields(attitudeAfterFusion), 1)?.bytes;
  if (!currentFrame) return undefined;
  const attitudeFields = decodeProtobufFields(currentFrame).filter((field) => field.fieldNumber === 3 && field.wireType === 2 && field.bytes);
  if (!attitudeFields.length) return undefined;
  const mid = attitudeFields[Math.floor(attitudeFields.length / 2)]!;
  return parseQuaternionMessage(mid.bytes!);
}

/** Converts a quaternion [w, x, y, z] to approximate horizon pitch/roll angles in degrees. */
export function quaternionToPitchRollDegrees(q: readonly [number, number, number, number]): { pitchDegrees: number; rollDegrees: number } {
  const [w, x, y, z] = q;
  const sinrCosp = 2 * (w * x + y * z);
  const cosrCosp = 1 - 2 * (x * x + y * y);
  const roll = Math.atan2(sinrCosp, cosrCosp);
  const sinp = Math.max(-1, Math.min(1, 2 * (w * y - z * x)));
  const pitch = Math.asin(sinp);
  return {
    pitchDegrees: (pitch * 180) / Math.PI,
    rollDegrees: (roll * 180) / Math.PI,
  };
}

/** Lists boxes inside an in-memory ISO BMFF slice. */
export function listBoxesInBuffer(buf: Uint8Array, start = 0, end = buf.byteLength): IsoBox[] {
  const boxes: IsoBox[] = [];
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let offset = start;
  while (offset + 8 <= end) {
    const size32 = view.getUint32(offset, false);
    const type = Buffer.from(buf.buffer, buf.byteOffset + offset + 4, 4).toString("latin1");
    let size = size32;
    let headerSize = 8;
    if (size32 === 1) {
      if (offset + 16 > end) break;
      const size64 = Number(view.getBigUint64(offset + 8, false));
      if (!Number.isSafeInteger(size64) || size64 < 16) break;
      size = size64;
      headerSize = 16;
    } else if (size32 === 0) {
      size = end - offset;
    }
    if (size < headerSize || offset + size > end) break;
    boxes.push({ type, offset, size, headerSize });
    offset += size;
  }
  return boxes;
}

/** Walks top-level ISO BMFF boxes on disk using bounded 16-byte header reads. */
export async function listTopLevelBoxes(filePath: string): Promise<IsoBox[]> {
  assertLocalMediaPath(filePath);
  const handle = await open(filePath, "r");
  try {
    const info = await handle.stat();
    const totalSize = info.size;
    const boxes: IsoBox[] = [];
    const header = Buffer.alloc(16);
    let offset = 0;
    let guard = 0;
    while (offset + 8 <= totalSize && guard < 512) {
      guard += 1;
      const toRead = Math.min(16, totalSize - offset);
      const { bytesRead } = await handle.read(header, 0, toRead, offset);
      if (bytesRead < 8) break;
      const size32 = header.readUInt32BE(0);
      const type = header.subarray(4, 8).toString("latin1");
      let size = size32;
      let headerSize = 8;
      if (size32 === 1) {
        if (bytesRead < 16) break;
        const size64 = Number(header.readBigUInt64BE(8));
        if (!Number.isSafeInteger(size64) || size64 < 16) break;
        size = size64;
        headerSize = 16;
      } else if (size32 === 0) {
        size = totalSize - offset;
      }
      if (size < headerSize || offset + size > totalSize) break;
      boxes.push({ type, offset, size, headerSize });
      offset += size;
    }
    return boxes;
  } finally {
    await handle.close();
  }
}

/**
 * Parses DJI `camd` protobuf records (from either raw protobuf bytes or a nested MP4 `camd` box).
 * Follows the verified Osmo 360 / Osmo 360 II / Avata 360 layout (1 = clip_meta, 2 = stream_meta, 3 = frame_meta).
 */
export function parseDjiCamdBuffer(camdPayload: Uint8Array): DjiCamdMetadata {
  let payload = camdPayload;
  const nestedBoxes = listBoxesInBuffer(camdPayload);
  const nestedMdat = nestedBoxes.find((box) => box.type === "mdat");
  if (nestedMdat) {
    payload = camdPayload.subarray(nestedMdat.offset + nestedMdat.headerSize, nestedMdat.offset + nestedMdat.size);
  }
  const fields = decodeProtobufFields(payload);
  let schemaFile: string | undefined;
  let serialNumber: string | undefined;
  let firmwareVersion: string | undefined;
  let cameraModel: string | undefined;
  let colorMode: "default" | "dlog_m" | "hlg" | undefined;
  let lenses: [DjiLensCalibration, DjiLensCalibration] | undefined;
  let imuSampleCount = 0;

  for (const field of fields) {
    if (field.wireType !== 2 || !field.bytes) continue;
    if (field.fieldNumber === 1 && !cameraModel) {
      const clipMetaFields = decodeProtobufFields(field.bytes);
      const headerBytes = firstField(clipMetaFields, 1)?.bytes;
      if (headerBytes) {
        const headerFields = decodeProtobufFields(headerBytes);
        schemaFile ??= utf8Text(firstField(headerFields, 1)?.bytes);
        serialNumber ??= utf8Text(firstField(headerFields, 5)?.bytes);
        firmwareVersion ??= utf8Text(firstField(headerFields, 6)?.bytes);
        cameraModel ??= utf8Text(firstField(headerFields, 10)?.bytes);
      }
    } else if (field.fieldNumber === 2) {
      colorMode ??= extractColorMode(field.bytes);
      lenses ??= extractTwoCalibratedLenses(field.bytes);
    } else if (field.fieldNumber === 3) {
      if (extractImuQuatFromFrameMeta(field.bytes)) imuSampleCount += 1;
    }
  }

  return {
    schemaFile,
    serialNumber,
    firmwareVersion,
    cameraModel,
    colorMode,
    lenses,
    hasImuTelemetry: imuSampleCount > 0,
    imuSampleCount,
  };
}

/** Extracts per-frame fused IMU attitude samples from a DJI `.OSV` file's `camd` box. */
export async function extractDjiOsvImuSamples(filePath: string, maxSamples = 18_000): Promise<DjiImuSample[]> {
  assertLocalMediaPath(filePath);
  const boxes = await listTopLevelBoxes(filePath);
  const camd = boxes.find((box) => box.type === "camd");
  if (!camd) return [];
  const bytesToRead = Math.min(camd.size - camd.headerSize, 32 * 1024 * 1024);
  const handle = await open(filePath, "r");
  try {
    const buffer = Buffer.alloc(bytesToRead);
    const { bytesRead } = await handle.read(buffer, 0, bytesToRead, camd.offset + camd.headerSize);
    const slice = buffer.subarray(0, bytesRead);
    const nestedMdat = listBoxesInBuffer(slice).find((box) => box.type === "mdat");
    const payload = nestedMdat
      ? slice.subarray(nestedMdat.offset + nestedMdat.headerSize, nestedMdat.offset + nestedMdat.size)
      : slice;
    const fields = decodeProtobufFields(payload);
    const samples: DjiImuSample[] = [];
    let frameIndex = 0;
    for (const field of fields) {
      if (field.fieldNumber !== 3 || field.wireType !== 2 || !field.bytes) continue;
      const q = extractImuQuatFromFrameMeta(field.bytes);
      if (q) {
        const { pitchDegrees, rollDegrees } = quaternionToPitchRollDegrees(q);
        samples.push({ frameIndex, quaternion: q, pitchDegrees, rollDegrees });
        if (samples.length >= maxSamples) break;
      }
      frameIndex += 1;
    }
    return samples;
  } finally {
    await handle.close();
  }
}

function parseSphericalXmlTag(xml: string, tag: string): string | undefined {
  const match = new RegExp(`<(?:[A-Za-z0-9_]+:)?${tag}>([^<]+)</(?:[A-Za-z0-9_]+:)?${tag}>`, "i").exec(xml);
  return match?.[1]?.trim();
}

function scanMoovForSphericalMetadata(moov: Uint8Array): MediaSphericalMetadata | undefined {
  let foundEquirect = false;
  let stereoMode: SphericalStereoMode = "mono";
  let initialYawDegrees: number | undefined;
  let initialPitchDegrees: number | undefined;
  let initialRollDegrees: number | undefined;

  const visitContainer = (start: number, end: number, depth: number) => {
    if (depth > 8) return;
    for (const box of listBoxesInBuffer(moov, start, end)) {
      const payloadStart = box.offset + box.headerSize;
      const payloadEnd = box.offset + box.size;
      if (box.type === "uuid" && payloadEnd - payloadStart >= 16) {
        const uuid = Buffer.from(moov.buffer, moov.byteOffset + payloadStart, 16);
        if (uuid.equals(SPATIAL_MEDIA_V1_UUID)) {
          const xml = Buffer.from(moov.buffer, moov.byteOffset + payloadStart + 16, payloadEnd - payloadStart - 16).toString("utf8");
          const spherical = parseSphericalXmlTag(xml, "Spherical")?.toLowerCase();
          const projection = parseSphericalXmlTag(xml, "ProjectionType")?.toLowerCase();
          const stereo = parseSphericalXmlTag(xml, "StereoMode")?.toLowerCase();
          if (spherical === "true" && (!projection || projection === "equirectangular")) {
            foundEquirect = true;
            if (stereo === "top-bottom") stereoMode = "top_bottom";
            else if (stereo === "left-right") stereoMode = "left_right";
            const yaw = Number(parseSphericalXmlTag(xml, "InitialViewHeadingDegrees"));
            const pitch = Number(parseSphericalXmlTag(xml, "InitialViewPitchDegrees"));
            const roll = Number(parseSphericalXmlTag(xml, "InitialViewRollDegrees"));
            if (Number.isFinite(yaw)) initialYawDegrees = yaw;
            if (Number.isFinite(pitch)) initialPitchDegrees = pitch;
            if (Number.isFinite(roll)) initialRollDegrees = roll;
          }
        }
      } else if (box.type === "equi") {
        foundEquirect = true;
      } else if (box.type === "st3d" && payloadEnd - payloadStart >= 5) {
        const modeByte = moov[payloadStart + 4];
        if (modeByte === 1) stereoMode = "top_bottom";
        else if (modeByte === 2) stereoMode = "left_right";
      } else if (["moov", "trak", "mdia", "minf", "stbl", "sv3d", "proj", "udta"].includes(box.type)) {
        visitContainer(payloadStart, payloadEnd, depth + 1);
      } else if (box.type === "stsd" && payloadEnd - payloadStart >= 8) {
        // Sample entry inside stsd (e.g. avc1 / hvc1) carries 78-byte VisualSampleEntry header before child boxes like sv3d/st3d.
        const entryStart = payloadStart + 8;
        for (const entry of listBoxesInBuffer(moov, entryStart, payloadEnd)) {
          if (entry.size > entry.headerSize + 78) {
            visitContainer(entry.offset + entry.headerSize + 78, entry.offset + entry.size, depth + 2);
          }
        }
      }
    }
  };

  visitContainer(0, moov.byteLength, 0);
  if (!foundEquirect) return undefined;
  return {
    schema: "editkin.spherical-media/v1",
    projection: "equirectangular",
    stereoMode,
    detectedBy: "spherical_metadata",
    ...(initialYawDegrees !== undefined ? { initialYawDegrees } : {}),
    ...(initialPitchDegrees !== undefined ? { initialPitchDegrees } : {}),
    ...(initialRollDegrees !== undefined ? { initialRollDegrees } : {}),
  };
}

async function findCompanionLrf(filePath: string): Promise<string | undefined> {
  const ext = extname(filePath);
  const stem = basename(filePath, ext);
  const folder = dirname(filePath);
  for (const suffix of [".LRF", ".lrf"]) {
    const candidate = join(folder, `${stem}${suffix}`);
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Optional companion proxy absent.
    }
  }
  return undefined;
}

/**
 * Inspects an ISO BMFF container (`.OSV`, `.LRF`, `.MP4`, `.MOV`) for DJI Osmo 360/Nano/Action
 * telemetry (`camd` box) and/or standard 360° spherical metadata (`uuid` XMP / `sv3d`).
 */
export async function inspectDjiOrSphericalContainer(filePath: string, videoStreamCount = 1): Promise<SphericalContainerInspection> {
  assertLocalMediaPath(filePath);
  const ext = extname(filePath).toLowerCase();
  if (![".osv", ".lrf", ".mp4", ".mov", ".m4v"].includes(ext)) {
    return { hasCamdBox: false, hasImuTelemetry: false };
  }
  let boxes: IsoBox[] = [];
  try {
    boxes = await listTopLevelBoxes(filePath);
  } catch {
    return { hasCamdBox: false, hasImuTelemetry: false };
  }
  const camdBox = boxes.find((box) => box.type === "camd");
  const moovBox = boxes.find((box) => box.type === "moov");
  let camd: DjiCamdMetadata | undefined;
  let moovSpherical: MediaSphericalMetadata | undefined;

  const handle = await open(filePath, "r");
  try {
    if (camdBox && camdBox.size > camdBox.headerSize) {
      const readLen = Math.min(camdBox.size - camdBox.headerSize, MAX_CAMD_HEADER_BYTES);
      const buf = Buffer.alloc(readLen);
      const { bytesRead } = await handle.read(buf, 0, readLen, camdBox.offset + camdBox.headerSize);
      camd = parseDjiCamdBuffer(buf.subarray(0, bytesRead));
    }
    if (moovBox && moovBox.size > moovBox.headerSize && moovBox.size <= MAX_MOOV_INSPECT_BYTES) {
      const buf = Buffer.alloc(moovBox.size);
      const { bytesRead } = await handle.read(buf, 0, moovBox.size, moovBox.offset);
      moovSpherical = scanMoovForSphericalMetadata(buf.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }

  const companionLrfUri = ext === ".osv" ? await findCompanionLrf(filePath) : undefined;
  const isOsvDualFisheye = ext === ".osv"
    || (Boolean(camd?.lenses) && videoStreamCount >= 2)
    || Boolean(camd?.cameraModel && /360/i.test(camd.cameraModel) && videoStreamCount >= 2);

  if (isOsvDualFisheye) {
    const spherical: MediaSphericalMetadata = {
      schema: "editkin.spherical-media/v1",
      projection: "dji_osv_dual_fisheye",
      stereoMode: "mono",
      cameraModel: camd?.cameraModel ?? "DJI Osmo 360",
      ...(camd?.firmwareVersion ? { firmwareVersion: camd.firmwareVersion } : {}),
      ...(camd?.schemaFile ? { schemaFile: camd.schemaFile } : {}),
      ...(camd?.colorMode ? { colorMode: camd.colorMode } : {}),
      detectedBy: camd?.lenses ? "dji_osv_camd" : "dji_osv_dual_stream",
      hasImuTelemetry: camd?.hasImuTelemetry ?? false,
      ...(companionLrfUri ? { companionLrfUri } : {}),
      ...(camd?.lenses ? { lenses: camd.lenses } : {}),
      rearStreamIndex: 0,
      frontStreamIndex: 1,
    };
    return {
      spherical,
      cameraModel: spherical.cameraModel,
      firmwareVersion: camd?.firmwareVersion,
      djiColorMode: camd?.colorMode,
      hasCamdBox: Boolean(camdBox),
      hasImuTelemetry: camd?.hasImuTelemetry ?? false,
      companionLrfUri,
    };
  }

  if (ext === ".lrf" && (camd?.lenses || (camd?.cameraModel && /360/i.test(camd.cameraModel)))) {
    const spherical: MediaSphericalMetadata = {
      schema: "editkin.spherical-media/v1",
      projection: "dual_fisheye_sbs",
      stereoMode: "mono",
      cameraModel: camd.cameraModel ?? "DJI Osmo 360 Proxy",
      ...(camd.firmwareVersion ? { firmwareVersion: camd.firmwareVersion } : {}),
      ...(camd.schemaFile ? { schemaFile: camd.schemaFile } : {}),
      ...(camd.colorMode ? { colorMode: camd.colorMode } : {}),
      detectedBy: "dji_osv_camd",
      hasImuTelemetry: camd.hasImuTelemetry,
      ...(camd.lenses ? { lenses: camd.lenses } : {}),
    };
    return {
      spherical,
      cameraModel: spherical.cameraModel,
      firmwareVersion: camd.firmwareVersion,
      djiColorMode: camd.colorMode,
      hasCamdBox: Boolean(camdBox),
      hasImuTelemetry: camd.hasImuTelemetry,
    };
  }

  if (moovSpherical) {
    const spherical: MediaSphericalMetadata = {
      ...moovSpherical,
      ...(camd?.cameraModel ? { cameraModel: camd.cameraModel } : {}),
      ...(camd?.firmwareVersion ? { firmwareVersion: camd.firmwareVersion } : {}),
      ...(camd?.colorMode ? { colorMode: camd.colorMode } : {}),
    };
    return {
      spherical,
      cameraModel: camd?.cameraModel,
      firmwareVersion: camd?.firmwareVersion,
      djiColorMode: camd?.colorMode,
      hasCamdBox: Boolean(camdBox),
      hasImuTelemetry: camd?.hasImuTelemetry ?? false,
    };
  }

  return {
    cameraModel: camd?.cameraModel,
    firmwareVersion: camd?.firmwareVersion,
    djiColorMode: camd?.colorMode,
    hasCamdBox: Boolean(camdBox),
    hasImuTelemetry: camd?.hasImuTelemetry ?? false,
  };
}

function buildSpatialMediaV1UuidBox(): Buffer {
  const xml = Buffer.from(
    '<?xml version="1.0"?>'
    + '<rdf:SphericalVideo xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" '
    + 'xmlns:GSpherical="http://ns.google.com/videos/1.0/spherical/">'
    + "<GSpherical:Spherical>true</GSpherical:Spherical>"
    + "<GSpherical:Stitched>true</GSpherical:Stitched>"
    + "<GSpherical:StitchingSoftware>Editkin 360</GSpherical:StitchingSoftware>"
    + "<GSpherical:ProjectionType>equirectangular</GSpherical:ProjectionType>"
    + "<GSpherical:StereoMode>mono</GSpherical:StereoMode>"
    + "</rdf:SphericalVideo>",
    "utf8",
  );
  const size = 8 + 16 + xml.length;
  const header = Buffer.alloc(8);
  header.writeUInt32BE(size, 0);
  header.write("uuid", 4, 4, "latin1");
  return Buffer.concat([header, SPATIAL_MEDIA_V1_UUID, xml]);
}

function shiftChunkOffsetsInPlace(moov: Buffer, delta: number): void {
  const visit = (start: number, end: number) => {
    for (const box of listBoxesInBuffer(moov, start, end)) {
      const payloadStart = box.offset + box.headerSize;
      const payloadEnd = box.offset + box.size;
      if (box.type === "stco" && payloadEnd - payloadStart >= 8) {
        const count = moov.readUInt32BE(payloadStart + 4);
        for (let i = 0; i < count && payloadStart + 8 + (i + 1) * 4 <= payloadEnd; i += 1) {
          const pos = payloadStart + 8 + i * 4;
          moov.writeUInt32BE(moov.readUInt32BE(pos) + delta, pos);
        }
      } else if (box.type === "co64" && payloadEnd - payloadStart >= 8) {
        const count = moov.readUInt32BE(payloadStart + 4);
        for (let i = 0; i < count && payloadStart + 8 + (i + 1) * 8 <= payloadEnd; i += 1) {
          const pos = payloadStart + 8 + i * 8;
          moov.writeBigUInt64BE(moov.readBigUInt64BE(pos) + BigInt(delta), pos);
        }
      } else if (["moov", "trak", "mdia", "minf", "stbl"].includes(box.type)) {
        visit(payloadStart, payloadEnd);
      }
    }
  };
  visit(0, moov.length);
}

function isVideoTrak(buf: Uint8Array, trak: IsoBox): boolean {
  const mdia = listBoxesInBuffer(buf, trak.offset + trak.headerSize, trak.offset + trak.size).find((b) => b.type === "mdia");
  if (!mdia) return false;
  const hdlr = listBoxesInBuffer(buf, mdia.offset + mdia.headerSize, mdia.offset + mdia.size).find((b) => b.type === "hdlr");
  if (!hdlr || hdlr.size < hdlr.headerSize + 12) return false;
  const handler = Buffer.from(buf.buffer, buf.byteOffset + hdlr.offset + hdlr.headerSize + 8, 4).toString("latin1");
  return handler === "vide";
}

/**
 * Injects Google Spatial Media v1 equirectangular 360° metadata (`uuid` box) into the first
 * video track of an MP4 file so YouTube, VLC, DJI players, and Editkin recognize it as 360°.
 */
export async function injectSpatialMediaV1Metadata(mp4Path: string): Promise<void> {
  assertLocalMediaPath(mp4Path);
  const original = await readFile(mp4Path);
  const topBoxes = listBoxesInBuffer(original);
  const moov = topBoxes.find((box) => box.type === "moov");
  const mdat = topBoxes.find((box) => box.type === "mdat");
  if (!moov || moov.headerSize !== 8) return;
  const moovSlice = original.subarray(moov.offset, moov.offset + moov.size);
  if (scanMoovForSphericalMetadata(moovSlice)) return;

  const moovChildren = listBoxesInBuffer(moovSlice, moov.headerSize, moovSlice.length);
  const videoTrak = moovChildren.find((child) => child.type === "trak" && child.headerSize === 8 && isVideoTrak(moovSlice, child));
  if (!videoTrak) return;

  const uuidBox = buildSpatialMediaV1UuidBox();
  const delta = uuidBox.length;
  const newTrak = Buffer.concat([
    moovSlice.subarray(videoTrak.offset, videoTrak.offset + videoTrak.size),
    uuidBox,
  ]);
  newTrak.writeUInt32BE(newTrak.length, 0);

  const newMoov = Buffer.concat([
    moovSlice.subarray(0, videoTrak.offset),
    newTrak,
    moovSlice.subarray(videoTrak.offset + videoTrak.size),
  ]);
  newMoov.writeUInt32BE(newMoov.length, 0);

  // Only shift chunk offsets when `moov` precedes `mdat` (e.g. `-movflags +faststart`).
  if (mdat && moov.offset < mdat.offset) {
    shiftChunkOffsetsInPlace(newMoov, delta);
  }

  const output = Buffer.concat([
    original.subarray(0, moov.offset),
    newMoov,
    original.subarray(moov.offset + moov.size),
  ]);
  const tempPath = `${mp4Path}.${process.pid}.spherical.tmp`;
  try {
    await writeFile(tempPath, output);
    await rename(tempPath, mp4Path);
  } finally {
    await rm(tempPath, { force: true });
  }
}
