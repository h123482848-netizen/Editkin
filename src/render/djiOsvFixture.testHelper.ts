function encodeVarint(value: number): Buffer {
  const bytes: number[] = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

export function pbTag(fieldNumber: number, wireType: number): Buffer {
  return encodeVarint((fieldNumber << 3) | wireType);
}

export function pbBytes(fieldNumber: number, payload: Buffer): Buffer {
  return Buffer.concat([pbTag(fieldNumber, 2), encodeVarint(payload.length), payload]);
}

export function pbString(fieldNumber: number, text: string): Buffer {
  return pbBytes(fieldNumber, Buffer.from(text, "utf8"));
}

export function pbFloat(fieldNumber: number, value: number): Buffer {
  const buf = Buffer.alloc(4);
  buf.writeFloatLE(value, 0);
  return Buffer.concat([pbTag(fieldNumber, 5), buf]);
}

export function pbVarint(fieldNumber: number, value: number): Buffer {
  return Buffer.concat([pbTag(fieldNumber, 0), encodeVarint(value)]);
}

export function mp4Box(type: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + payload.length, 0);
  header.write(type, 4, 4, "latin1");
  return Buffer.concat([header, payload]);
}

function buildDewarpParams(yaw: number, pitch: number, roll: number, quat: [number, number, number, number]): Buffer {
  const packedP = Buffer.alloc(8);
  packedP.writeFloatLE(0.00022, 0);
  packedP.writeFloatLE(-0.00184, 4);
  const quatMsg = Buffer.concat([
    pbFloat(1, quat[0]),
    pbFloat(2, quat[1]),
    pbFloat(3, quat[2]),
    pbFloat(4, quat[3]),
  ]);
  return Buffer.concat([
    pbFloat(1, 1039.39),
    pbFloat(2, 1039.51),
    pbFloat(3, 1933.66),
    pbFloat(4, 1912.35),
    pbFloat(5, 0.07275),
    pbFloat(6, -0.02460),
    pbFloat(7, 0.01725),
    pbFloat(8, -0.00826),
    pbFloat(10, 3840),
    pbFloat(11, 3840),
    pbFloat(12, yaw),
    pbFloat(13, pitch),
    pbFloat(14, roll),
    pbFloat(15, 0.00108),
    pbBytes(20, packedP),
    pbBytes(28, quatMsg),
  ]);
}

export function buildSyntheticDjiCamdBox(options: {
  model?: string;
  schemaFile?: string;
  colorMode?: number;
  dewarpContainerField?: 5 | 6;
} = {}): Buffer {
  const clipHeader = Buffer.concat([
    pbString(1, options.schemaFile ?? "dvtm_oq101.proto"),
    pbString(5, "OSMO360TEST0001"),
    pbString(6, "10.00.05.06"),
    pbString(10, options.model ?? "Osmo 360"),
  ]);
  const clipMeta = pbBytes(1, clipHeader);

  const colorModeMsg = pbVarint(1, options.colorMode ?? 19);
  const cameraStreamMeta = pbBytes(4, colorModeMsg);
  const dewarpContainer = Buffer.concat([
    pbBytes(1, buildDewarpParams(-179.12, 90.09, 0.25, [0.007, 0.0, 0.0, -0.9999])),
    pbBytes(2, buildDewarpParams(-0.07, 90.08, 0.86, [0.9999, 0.0, 0.0, 0.011])),
  ]);
  const streamMeta = Buffer.concat([
    pbBytes(2, cameraStreamMeta),
    pbBytes(options.dewarpContainerField ?? 6, dewarpContainer),
  ]);

  const imuQuat = Buffer.concat([pbFloat(1, 0.998), pbFloat(2, 0.02), pbFloat(3, -0.04), pbFloat(4, 0.0)]);
  const currentFrame = pbBytes(3, imuQuat);
  const attitudeAfterFusion = pbBytes(1, currentFrame);
  const imuMeta = pbBytes(2, attitudeAfterFusion);
  const frameMeta = pbBytes(3, imuMeta);

  const protobufStream = Buffer.concat([
    pbBytes(1, clipMeta),
    pbBytes(2, streamMeta),
    pbBytes(3, frameMeta),
  ]);
  const nestedMp4 = Buffer.concat([
    mp4Box("ftyp", Buffer.from("isom\0\0\0\0isom", "latin1")),
    mp4Box("mdat", protobufStream),
  ]);
  return mp4Box("camd", nestedMp4);
}
