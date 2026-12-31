export type Spherical360Easing = "linear" | "hold" | "ease_in" | "ease_out" | "ease_in_out" | "spring_soft";
export type SphericalSourceFormat = "equirectangular" | "dji_osv_dual_fisheye" | "dual_fisheye_sbs";
export type SphericalStereoMode = "mono" | "top_bottom" | "left_right";
export type SphericalOutputProjection = "rectilinear" | "stereographic" | "fisheye" | "pannini" | "equirectangular";

export interface DjiLensCalibration {
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  k1: number;
  k2: number;
  k3: number;
  k4: number;
  k5?: number;
  p1?: number;
  p2?: number;
  width: number;
  height: number;
  yawDegrees: number;
  pitchDegrees: number;
  rollDegrees: number;
  /** Optional unit quaternion [w, x, y, z] from cam_extri_q (field 28). */
  extrinsicQuaternion?: [number, number, number, number];
}

export interface MediaSphericalMetadata {
  schema: "editkin.spherical-media/v1";
  projection: SphericalSourceFormat;
  stereoMode: SphericalStereoMode;
  cameraModel?: string;
  firmwareVersion?: string;
  schemaFile?: string;
  colorMode?: "default" | "dlog_m" | "hlg";
  detectedBy: "dji_osv_camd" | "dji_osv_dual_stream" | "spherical_metadata" | "manual";
  hasImuTelemetry?: boolean;
  companionLrfUri?: string;
  stitchedEquirectUri?: string;
  lenses?: [DjiLensCalibration, DjiLensCalibration];
  rearStreamIndex?: number;
  frontStreamIndex?: number;
  initialYawDegrees?: number;
  initialPitchDegrees?: number;
  initialRollDegrees?: number;
}

export interface Spherical360Keyframe {
  id: string;
  time: number;
  yawDegrees: number;
  pitchDegrees: number;
  rollDegrees: number;
  fovDegrees: number;
  easing: Spherical360Easing;
}

export interface Spherical360Settings {
  schema: "editkin.spherical-360/v1";
  enabled: boolean;
  outputProjection: SphericalOutputProjection;
  yawDegrees: number;
  pitchDegrees: number;
  rollDegrees: number;
  fovDegrees: number;
  horizonLock: boolean;
  /** Angular width (degrees) of the cosine seam feather band when stitching dual-fisheye .OSV. */
  stitchSeamBlendDegrees?: number;
  keyframes: Spherical360Keyframe[];
}

export interface Spherical360Pose {
  yawDegrees: number;
  pitchDegrees: number;
  rollDegrees: number;
  fovDegrees: number;
}

export type Spherical360PresetId =
  | "front_normal"
  | "action_wide"
  | "selfie_rear"
  | "tiny_planet"
  | "fpv_fisheye"
  | "pannini_wide"
  | "equirect_360";

export interface Spherical360Preset {
  id: Spherical360PresetId;
  name: string;
  summary: string;
  settings: Spherical360Settings;
}

export const SPHERICAL_360_MAX_KEYFRAMES = 64;
export const SPHERICAL_360_MIN_FOV = 20;
export const SPHERICAL_360_MAX_FOV = 150;

export const DEFAULT_SPHERICAL_360: Spherical360Settings = {
  schema: "editkin.spherical-360/v1",
  enabled: true,
  outputProjection: "rectilinear",
  yawDegrees: 0,
  pitchDegrees: 0,
  rollDegrees: 0,
  fovDegrees: 95,
  horizonLock: true,
  stitchSeamBlendDegrees: 6,
  keyframes: [],
};

/**
 * Nominal dual-fisheye Kannala-Brandt calibration for DJI Osmo 360 (3840x3840 per lens)
 * used only as a fallback when an .OSV file lacks a readable camd/djmd calibration record.
 */
export const NOMINAL_OSMO_360_LENSES: readonly [DjiLensCalibration, DjiLensCalibration] = [
  {
    fx: 1038,
    fy: 1038,
    cx: 1920,
    cy: 1920,
    k1: 0.08,
    k2: -0.032,
    k3: 0.021,
    k4: -0.009,
    k5: 0.0012,
    p1: 0,
    p2: 0,
    width: 3840,
    height: 3840,
    yawDegrees: 180,
    pitchDegrees: 90,
    rollDegrees: 0,
  },
  {
    fx: 1038,
    fy: 1038,
    cx: 1920,
    cy: 1920,
    k1: 0.08,
    k2: -0.032,
    k3: 0.021,
    k4: -0.009,
    k5: 0.0012,
    p1: 0,
    p2: 0,
    width: 3840,
    height: 3840,
    yawDegrees: 0,
    pitchDegrees: 90,
    rollDegrees: 0,
  },
];

export const SPHERICAL_360_PRESETS: readonly Spherical360Preset[] = [
  {
    id: "front_normal",
    name: "標準平面",
    summary: "前方視角 95°，適合日常與旅遊剪輯",
    settings: { ...DEFAULT_SPHERICAL_360, outputProjection: "rectilinear", yawDegrees: 0, pitchDegrees: 0, rollDegrees: 0, fovDegrees: 95 },
  },
  {
    id: "action_wide",
    name: "超廣角運動",
    summary: "118° 寬廣透視，強化速度與空間張力",
    settings: { ...DEFAULT_SPHERICAL_360, outputProjection: "rectilinear", yawDegrees: 0, pitchDegrees: -4, rollDegrees: 0, fovDegrees: 118 },
  },
  {
    id: "selfie_rear",
    name: "後鏡自拍",
    summary: "轉向 180° 面向拍攝者與自拍棒方向",
    settings: { ...DEFAULT_SPHERICAL_360, outputProjection: "rectilinear", yawDegrees: 180, pitchDegrees: 0, rollDegrees: 0, fovDegrees: 100 },
  },
  {
    id: "tiny_planet",
    name: "小行星視角",
    summary: "球面立體投影俯視 360° 全景星球效果",
    settings: { ...DEFAULT_SPHERICAL_360, outputProjection: "stereographic", yawDegrees: 0, pitchDegrees: -90, rollDegrees: 0, fovDegrees: 135 },
  },
  {
    id: "fpv_fisheye",
    name: "FPV 魚眼",
    summary: "動感魚眼投影，適合騎行與極限運動",
    settings: { ...DEFAULT_SPHERICAL_360, outputProjection: "fisheye", yawDegrees: 0, pitchDegrees: -5, rollDegrees: 0, fovDegrees: 130 },
  },
  {
    id: "pannini_wide",
    name: "建築廣角",
    summary: "Pannini 投影保留垂直線條，減少邊緣拉扯",
    settings: { ...DEFAULT_SPHERICAL_360, outputProjection: "pannini", yawDegrees: 0, pitchDegrees: 0, rollDegrees: 0, fovDegrees: 115 },
  },
  {
    id: "equirect_360",
    name: "全景 360° 輸出",
    summary: "保留 2:1 等距柱狀並寫入球面標記供 YouTube / VR 播放",
    settings: { ...DEFAULT_SPHERICAL_360, outputProjection: "equirectangular", yawDegrees: 0, pitchDegrees: 0, rollDegrees: 0, fovDegrees: 95 },
  },
];

export function spherical360FromPreset(presetId: Spherical360PresetId, current?: Spherical360Settings): Spherical360Settings {
  const preset = SPHERICAL_360_PRESETS.find((item) => item.id === presetId);
  if (!preset) throw new Error(`找不到 360° 取景預設：${presetId}`);
  return {
    ...structuredClone(preset.settings),
    horizonLock: current?.horizonLock ?? preset.settings.horizonLock,
    stitchSeamBlendDegrees: current?.stitchSeamBlendDegrees ?? preset.settings.stitchSeamBlendDegrees,
    keyframes: current ? structuredClone(current.keyframes) : [],
  };
}

export function isSphericalAsset(asset?: { spherical?: MediaSphericalMetadata }): boolean {
  return Boolean(asset?.spherical);
}

export function isDjiOsvAsset(asset?: { spherical?: MediaSphericalMetadata }): boolean {
  return asset?.spherical?.projection === "dji_osv_dual_fisheye";
}

export function isSphericalClipActive(clip?: { spherical360?: Spherical360Settings }): boolean {
  return Boolean(clip?.spherical360?.enabled);
}

function easeProgress(easing: Spherical360Easing, raw: number): number {
  const progress = Math.max(0, Math.min(1, raw));
  if (easing === "hold") return progress >= 1 ? 1 : 0;
  if (easing === "ease_in") return progress * progress;
  if (easing === "ease_out") return 1 - (1 - progress) ** 2;
  if (easing === "ease_in_out") return progress < 0.5 ? 2 * progress * progress : 1 - ((-2 * progress + 2) ** 2) / 2;
  if (easing === "spring_soft") {
    if (progress <= 0 || progress >= 1) return progress;
    return 1 - Math.exp(-6.5 * progress) * Math.cos(Math.PI * 1.5 * progress);
  }
  return progress;
}

export function wrapDegrees180(degrees: number): number {
  let value = ((degrees + 180) % 360 + 360) % 360 - 180;
  if (Object.is(value, -0)) value = 0;
  return value;
}

export function evaluateSpherical360Pose(settings: Spherical360Settings, localTime: number, fps?: number): Spherical360Pose {
  const base: Spherical360Pose = {
    yawDegrees: settings.yawDegrees,
    pitchDegrees: settings.pitchDegrees,
    rollDegrees: settings.rollDegrees,
    fovDegrees: settings.fovDegrees,
  };
  if (!settings.keyframes.length) return base;
  const time = Math.max(0, fps && Number.isFinite(fps) && fps > 0 ? Math.round(localTime * fps) / fps : localTime);
  const points: Array<{ time: number; pose: Spherical360Pose; easing: Spherical360Easing }> = settings.keyframes[0]!.time === 0
    ? settings.keyframes.map((kf) => ({
      time: kf.time,
      pose: { yawDegrees: kf.yawDegrees, pitchDegrees: kf.pitchDegrees, rollDegrees: kf.rollDegrees, fovDegrees: kf.fovDegrees },
      easing: kf.easing,
    }))
    : [
      { time: 0, pose: base, easing: "linear" },
      ...settings.keyframes.map((kf) => ({
        time: kf.time,
        pose: { yawDegrees: kf.yawDegrees, pitchDegrees: kf.pitchDegrees, rollDegrees: kf.rollDegrees, fovDegrees: kf.fovDegrees },
        easing: kf.easing,
      })),
    ];
  const first = points[0]!;
  if (time <= first.time + 1e-9) return { ...first.pose };
  const last = points[points.length - 1]!;
  if (time >= last.time - 1e-9) return { ...last.pose };
  for (let index = 0; index < points.length - 1; index += 1) {
    const prev = points[index]!;
    const next = points[index + 1]!;
    if (time <= next.time + 1e-9) {
      const span = Math.max(1e-9, next.time - prev.time);
      const ratio = easeProgress(next.easing, (time - prev.time) / span);
      return {
        yawDegrees: prev.pose.yawDegrees + (next.pose.yawDegrees - prev.pose.yawDegrees) * ratio,
        pitchDegrees: Math.max(-90, Math.min(90, prev.pose.pitchDegrees + (next.pose.pitchDegrees - prev.pose.pitchDegrees) * ratio)),
        rollDegrees: Math.max(-180, Math.min(180, prev.pose.rollDegrees + (next.pose.rollDegrees - prev.pose.rollDegrees) * ratio)),
        fovDegrees: Math.max(SPHERICAL_360_MIN_FOV, Math.min(SPHERICAL_360_MAX_FOV, prev.pose.fovDegrees + (next.pose.fovDegrees - prev.pose.fovDegrees) * ratio)),
      };
    }
  }
  return { ...last.pose };
}

/** Kannala-Brandt fisheye radial polynomial: r(theta) = theta * (1 + k1*theta^2 + ... + k5*theta^10). */
export function kannalaBrandtRadius(theta: number, k1: number, k2: number, k3: number, k4: number, k5 = 0): number {
  const t2 = theta * theta;
  const t4 = t2 * t2;
  const t6 = t4 * t2;
  const t8 = t4 * t4;
  const t10 = t8 * t2;
  return theta * (1 + k1 * t2 + k2 * t4 + k3 * t6 + k4 * t8 + k5 * t10);
}

export type Mat3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

/** Converts unit quaternion [w, x, y, z] to a 3x3 rotation matrix. */
export function quaternionToMat3(q: readonly [number, number, number, number]): Mat3 {
  const norm = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  const w = q[0] / norm;
  const x = q[1] / norm;
  const y = q[2] / norm;
  const z = q[3] / norm;
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
    [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
    [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
  ];
}

export function mulMat3(a: Mat3, b: Mat3): Mat3 {
  const cell = (r: number, c: number) => a[r]![0] * b[0]![c] + a[r]![1] * b[1]![c] + a[r]![2] * b[2]![c];
  return [
    [cell(0, 0), cell(0, 1), cell(0, 2)],
    [cell(1, 0), cell(1, 1), cell(1, 2)],
    [cell(2, 0), cell(2, 1), cell(2, 2)],
  ];
}

export function transposeMat3(m: Mat3): Mat3 {
  return [
    [m[0][0], m[1][0], m[2][0]],
    [m[0][1], m[1][1], m[2][1]],
    [m[0][2], m[1][2], m[2][2]],
  ];
}

export function mulMat3Vec3(m: Mat3, v: readonly [number, number, number]): [number, number, number] {
  return [
    m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
    m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
    m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
  ];
}

/**
 * Builds world-to-lens rotation matrix from DJI DewarpParams yaw/pitch/roll (degrees).
 * World frame: x forward (front lens axis), y left, z up.
 * Follows the verified Osmo 360 / OSVplat convention: az = yaw, el = 90 - pitch.
 */
export function djiWorldToLensMat3(yawDegrees: number, pitchDegrees: number, rollDegrees: number): Mat3 {
  const az = (yawDegrees * Math.PI) / 180;
  const el = ((90 - pitchDegrees) * Math.PI) / 180;
  const roll = (rollDegrees * Math.PI) / 180;
  const cosEl = Math.cos(el);
  const z: [number, number, number] = [cosEl * Math.cos(az), cosEl * Math.sin(az), Math.sin(el)];
  let x: [number, number, number] = [Math.sin(az), -Math.cos(az), 0];
  const xLen = Math.hypot(x[0], x[1], x[2]) || 1;
  x = [x[0] / xLen, x[1] / xLen, x[2] / xLen];
  const y: [number, number, number] = [
    z[1] * x[2] - z[2] * x[1],
    z[2] * x[0] - z[0] * x[2],
    z[0] * x[1] - z[1] * x[0],
  ];
  const c = Math.cos(roll);
  const s = Math.sin(roll);
  const rx: [number, number, number] = [c * x[0] + s * y[0], c * x[1] + s * y[1], c * x[2] + s * y[2]];
  const ry: [number, number, number] = [-s * x[0] + c * y[0], -s * x[1] + c * y[1], -s * x[2] + c * y[2]];
  return [rx, ry, z];
}

function assertLensCalibration(lens: DjiLensCalibration, label: string): void {
  const required = [lens.fx, lens.fy, lens.cx, lens.cy, lens.k1, lens.k2, lens.k3, lens.k4, lens.width, lens.height, lens.yawDegrees, lens.pitchDegrees, lens.rollDegrees];
  if (!required.every(Number.isFinite) || lens.fx <= 0 || lens.fy <= 0 || lens.width <= 0 || lens.height <= 0) {
    throw new Error(`${label} 的鏡頭校準參數不合法`);
  }
  if (lens.k5 !== undefined && !Number.isFinite(lens.k5)) throw new Error(`${label} 的 k5 參數不合法`);
  if ((lens.p1 !== undefined && !Number.isFinite(lens.p1)) || (lens.p2 !== undefined && !Number.isFinite(lens.p2))) {
    throw new Error(`${label} 的切向畸變參數不合法`);
  }
  if (lens.extrinsicQuaternion) {
    if (lens.extrinsicQuaternion.length !== 4 || !lens.extrinsicQuaternion.every(Number.isFinite)) {
      throw new Error(`${label} 的 extrinsicQuaternion 不合法`);
    }
    const norm = Math.hypot(...lens.extrinsicQuaternion);
    if (norm < 0.01) throw new Error(`${label} 的 extrinsicQuaternion 長度不可為 0`);
  }
}

export function assertMediaSphericalMetadata(meta: MediaSphericalMetadata): void {
  if (meta.schema !== "editkin.spherical-media/v1") throw new Error("全景素材 schema 不合法");
  if (!["equirectangular", "dji_osv_dual_fisheye", "dual_fisheye_sbs"].includes(meta.projection)) {
    throw new Error(`不支援的全景投影來源：${String(meta.projection)}`);
  }
  if (!["mono", "top_bottom", "left_right"].includes(meta.stereoMode)) {
    throw new Error(`不支援的全景立體模式：${String(meta.stereoMode)}`);
  }
  if (meta.stereoMode !== "mono") {
    throw new Error("目前只支援單眼（Mono）360° 全景影片；立體全景尚未支援");
  }
  if (meta.lenses) {
    if (meta.lenses.length !== 2) throw new Error("雙魚眼鏡頭校準必須剛好包含前後兩組參數");
    assertLensCalibration(meta.lenses[0], "鏡頭 0");
    assertLensCalibration(meta.lenses[1], "鏡頭 1");
  }
  for (const angle of [meta.initialYawDegrees, meta.initialPitchDegrees, meta.initialRollDegrees]) {
    if (angle !== undefined && (!Number.isFinite(angle) || Math.abs(angle) > 360)) {
      throw new Error("全景初始姿態角度超出合理範圍");
    }
  }
}

export function assertSpherical360Settings(settings: Spherical360Settings, clipDuration?: number): void {
  if (settings.schema !== "editkin.spherical-360/v1") throw new Error("360° 取景 schema 不合法");
  if (!["rectilinear", "stereographic", "fisheye", "pannini", "equirectangular"].includes(settings.outputProjection)) {
    throw new Error(`不支援的 360° 輸出投影：${String(settings.outputProjection)}`);
  }
  if (!Number.isFinite(settings.yawDegrees) || Math.abs(settings.yawDegrees) > 360) {
    throw new Error("360° Yaw 角度必須介於 -360° 與 360°");
  }
  if (!Number.isFinite(settings.pitchDegrees) || Math.abs(settings.pitchDegrees) > 90) {
    throw new Error("360° Pitch 角度必須介於 -90° 與 90°");
  }
  if (!Number.isFinite(settings.rollDegrees) || Math.abs(settings.rollDegrees) > 180) {
    throw new Error("360° Roll 角度必須介於 -180° 與 180°");
  }
  if (!Number.isFinite(settings.fovDegrees) || settings.fovDegrees < SPHERICAL_360_MIN_FOV || settings.fovDegrees > SPHERICAL_360_MAX_FOV) {
    throw new Error(`360° 視角（FOV）必須介於 ${SPHERICAL_360_MIN_FOV}° 與 ${SPHERICAL_360_MAX_FOV}°`);
  }
  if (settings.stitchSeamBlendDegrees !== undefined
    && (!Number.isFinite(settings.stitchSeamBlendDegrees) || settings.stitchSeamBlendDegrees < 0 || settings.stitchSeamBlendDegrees > 30)) {
    throw new Error("雙魚眼拼接羽化角度必須介於 0° 與 30°");
  }
  if (!Array.isArray(settings.keyframes) || settings.keyframes.length > SPHERICAL_360_MAX_KEYFRAMES) {
    throw new Error(`360° 取景關鍵幀最多支援 ${SPHERICAL_360_MAX_KEYFRAMES} 個`);
  }
  const seenIds = new Set<string>();
  let previousTime = -1;
  for (const keyframe of settings.keyframes) {
    if (!keyframe.id.trim() || seenIds.has(keyframe.id)) throw new Error(`360° 關鍵幀 id 不合法或重複：${keyframe.id}`);
    seenIds.add(keyframe.id);
    if (!Number.isFinite(keyframe.time) || keyframe.time < 0 || keyframe.time <= previousTime) {
      throw new Error("360° 關鍵幀時間必須嚴格遞增且不可為負數");
    }
    if (clipDuration !== undefined && keyframe.time > clipDuration + 1e-6) {
      throw new Error("360° 關鍵幀時間超出片段長度");
    }
    previousTime = keyframe.time;
    if (!Number.isFinite(keyframe.yawDegrees) || Math.abs(keyframe.yawDegrees) > 360
      || !Number.isFinite(keyframe.pitchDegrees) || Math.abs(keyframe.pitchDegrees) > 90
      || !Number.isFinite(keyframe.rollDegrees) || Math.abs(keyframe.rollDegrees) > 180
      || !Number.isFinite(keyframe.fovDegrees) || keyframe.fovDegrees < SPHERICAL_360_MIN_FOV || keyframe.fovDegrees > SPHERICAL_360_MAX_FOV) {
      throw new Error(`360° 關鍵幀 ${keyframe.id} 的角度或 FOV 參數不合法`);
    }
  }
}
