import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import {
  djiWorldToLensMat3,
  kannalaBrandtRadius,
  mulMat3,
  mulMat3Vec3,
  NOMINAL_OSMO_360_LENSES,
  quaternionToMat3,
  transposeMat3,
  type DjiLensCalibration,
  type Mat3,
  type MediaSphericalMetadata,
} from "../domain/spherical360";
import { assertLocalMediaPath } from "../shared/localMediaPath";
import { extractDjiOsvImuSamples, injectSpatialMediaV1Metadata, inspectDjiOrSphericalContainer } from "./djiOsvParser";
import { probeMedia, runProcess } from "./mediaProcess";

export interface DjiOsvStitchMapFiles {
  rearXPath: string;
  rearYPath: string;
  frontXPath: string;
  frontYPath: string;
  blendMaskPath: string;
  outputWidth: number;
  outputHeight: number;
}

export interface DjiOsvStitchOptions {
  sourcePath: string;
  outputPath: string;
  spherical?: MediaSphericalMetadata;
  outputWidth?: number;
  outputHeight?: number;
  seamBlendDegrees?: number;
  horizonLock?: boolean;
  ffmpegPath?: string;
  ffprobePath?: string;
  timeoutMs?: number;
  /** Optional target encoding profile: 'master' keeps high-bitrate 10-bit/8-bit quality; 'proxy' outputs fast 8-bit H.264 for browser WebGL preview. */
  profile?: "master" | "proxy";
  /** Optional trim window in seconds for fast segment-only stitching during formal render. */
  startSeconds?: number;
  durationSeconds?: number;
}

export interface DjiOsvStitchResult {
  outputPath: string;
  width: number;
  height: number;
  duration: number;
  cameraModel?: string;
  usedCalibration: "camd" | "nominal";
  horizonLocked: boolean;
  cacheHit: boolean;
}

function writePgm16(width: number, height: number, data: Uint16Array): Buffer {
  const header = Buffer.from(`P5\n${width} ${height}\n65535\n`, "ascii");
  const body = Buffer.allocUnsafe(data.length * 2);
  for (let i = 0; i < data.length; i += 1) {
    body.writeUInt16BE(data[i]!, i * 2);
  }
  return Buffer.concat([header, body]);
}

function writePgm8(width: number, height: number, data: Uint8Array): Buffer {
  const header = Buffer.from(`P5\n${width} ${height}\n255\n`, "ascii");
  return Buffer.concat([header, Buffer.from(data.buffer, data.byteOffset, data.byteLength)]);
}

function dotVec3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function resolveLensMatrices(lenses: readonly [DjiLensCalibration, DjiLensCalibration]): [Mat3, Mat3] {
  const m0 = djiWorldToLensMat3(lenses[0].yawDegrees, lenses[0].pitchDegrees, lenses[0].rollDegrees);
  const m1Euler = djiWorldToLensMat3(lenses[1].yawDegrees, lenses[1].pitchDegrees, lenses[1].rollDegrees);
  if (lenses[0].extrinsicQuaternion && lenses[1].extrinsicQuaternion) {
    const q0 = quaternionToMat3(lenses[0].extrinsicQuaternion);
    const q1 = quaternionToMat3(lenses[1].extrinsicQuaternion);
    // Camera-frame extrinsic (cam_extri_q): Q1 * Q0^T * M0
    const candCamFrame = mulMat3(mulMat3(q1, transposeMat3(q0)), m0);
    // Rig-frame extrinsic (cam_imu_extri_q): M0 * Q0^T * Q1
    const candRigFrame = mulMat3(m0, mulMat3(transposeMat3(q0), q1));
    const camScore = dotVec3(candCamFrame[2], m1Euler[2]);
    const rigScore = dotVec3(candRigFrame[2], m1Euler[2]);
    if (camScore >= rigScore && camScore > 0.95) return [m0, candCamFrame];
    if (rigScore > 0.95) return [m0, candRigFrame];
  }
  return [m0, m1Euler];
}

function projectRayToLensPixel(
  lens: DjiLensCalibration,
  worldToLens: Mat3,
  worldRay: readonly [number, number, number],
  srcWidth: number,
  srcHeight: number,
): { u: number; v: number; theta: number } {
  const [lx, ly, lz] = mulMat3Vec3(worldToLens, worldRay);
  const rho = Math.hypot(lx, ly);
  const theta = Math.atan2(rho, lz);
  const r = kannalaBrandtRadius(theta, lens.k1, lens.k2, lens.k3, lens.k4, lens.k5 ?? 0);
  const ux = rho > 1e-9 ? lx / rho : 0;
  const uy = rho > 1e-9 ? ly / rho : 0;
  const dx = r * ux;
  const dy = r * uy;
  let xd = dx;
  let yd = dy;
  if (lens.p1 || lens.p2) {
    const p1 = lens.p1 ?? 0;
    const p2 = lens.p2 ?? 0;
    const r2 = dx * dx + dy * dy;
    xd = dx + 2 * p1 * dx * dy + p2 * (r2 + 2 * dx * dx);
    yd = dy + p1 * (r2 + 2 * dy * dy) + 2 * p2 * dx * dy;
  }
  const scaleX = srcWidth / lens.width;
  const scaleY = srcHeight / lens.height;
  const px = Math.round((lens.cx + lens.fx * xd) * scaleX);
  const py = Math.round((lens.cy + lens.fy * yd) * scaleY);
  return {
    u: Math.max(0, Math.min(srcWidth - 1, px)),
    v: Math.max(0, Math.min(srcHeight - 1, py)),
    theta,
  };
}

/**
 * Generates calibrated 16-bit PGM X/Y remap LUTs and an 8-bit cosine seam feather mask
 * for FFmpeg `remap` + `maskedmerge` dual-fisheye -> 2:1 Equirectangular stitching.
 */
export async function generateDjiDualFisheyeStitchMaps(
  directory: string,
  lenses: readonly [DjiLensCalibration, DjiLensCalibration],
  srcWidth: number,
  srcHeight: number,
  outputWidth: number,
  outputHeight: number,
  seamBlendDegrees = 6,
): Promise<DjiOsvStitchMapFiles> {
  await mkdir(directory, { recursive: true });
  const total = outputWidth * outputHeight;
  const rearX = new Uint16Array(total);
  const rearY = new Uint16Array(total);
  const frontX = new Uint16Array(total);
  const frontY = new Uint16Array(total);
  const blendMask = new Uint8Array(total);

  const [mRear, mFront] = resolveLensMatrices(lenses);
  const halfBandRad = Math.max(1e-4, (Math.max(0, Math.min(30, seamBlendDegrees)) * Math.PI) / 180);

  for (let py = 0; py < outputHeight; py += 1) {
    const lat = (0.5 - (py + 0.5) / outputHeight) * Math.PI;
    const cosLat = Math.cos(lat);
    const wz = Math.sin(lat);
    const rowOffset = py * outputWidth;
    for (let px = 0; px < outputWidth; px += 1) {
      const lon = ((px + 0.5) / outputWidth - 0.5) * 2 * Math.PI;
      const worldRay: [number, number, number] = [cosLat * Math.cos(lon), -cosLat * Math.sin(lon), wz];
      const rear = projectRayToLensPixel(lenses[0], mRear, worldRay, srcWidth, srcHeight);
      const front = projectRayToLensPixel(lenses[1], mFront, worldRay, srcWidth, srcHeight);
      const idx = rowOffset + px;
      rearX[idx] = rear.u;
      rearY[idx] = rear.v;
      frontX[idx] = front.u;
      frontY[idx] = front.v;
      // delta < 0 => closer to front lens; delta > 0 => closer to rear lens.
      const delta = front.theta - rear.theta;
      const t = Math.max(0, Math.min(1, (halfBandRad - delta) / (2 * halfBandRad)));
      const weightFront = 0.5 - 0.5 * Math.cos(t * Math.PI);
      blendMask[idx] = Math.round(weightFront * 255);
    }
  }

  const rearXPath = join(directory, "rear_x.pgm");
  const rearYPath = join(directory, "rear_y.pgm");
  const frontXPath = join(directory, "front_x.pgm");
  const frontYPath = join(directory, "front_y.pgm");
  const blendMaskPath = join(directory, "seam_mask.pgm");
  await Promise.all([
    writeFile(rearXPath, writePgm16(outputWidth, outputHeight, rearX)),
    writeFile(rearYPath, writePgm16(outputWidth, outputHeight, rearY)),
    writeFile(frontXPath, writePgm16(outputWidth, outputHeight, frontX)),
    writeFile(frontYPath, writePgm16(outputWidth, outputHeight, frontY)),
    writeFile(blendMaskPath, writePgm8(outputWidth, outputHeight, blendMask)),
  ]);
  return { rearXPath, rearYPath, frontXPath, frontYPath, blendMaskPath, outputWidth, outputHeight };
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

function evenDimension(value: number, minimum: number, maximum: number): number {
  const clamped = Math.max(minimum, Math.min(maximum, Math.round(value)));
  return Math.max(minimum, Math.floor(clamped / 2) * 2);
}

/**
 * Stitches a native DJI `.OSV` (two square fisheye streams) or `.LRF` (side-by-side dual fisheye)
 * file into a 2:1 Equirectangular MP4 with calibrated Kannala-Brandt remap, smooth cosine seam
 * blending, optional IMU horizon leveling, preserved audio, and Google Spatial Media v1 metadata.
 */
export async function stitchDjiOsvToEquirectangular(options: DjiOsvStitchOptions): Promise<DjiOsvStitchResult> {
  assertLocalMediaPath(options.sourcePath);
  assertLocalMediaPath(options.outputPath);
  const ffmpegPath = options.ffmpegPath ?? "ffmpeg";
  const ffprobePath = options.ffprobePath ?? "ffprobe";
  const timeoutMs = options.timeoutMs ?? 15 * 60_000;
  const profile = options.profile ?? "master";

  const [probe, container] = await Promise.all([
    probeMedia(options.sourcePath, ffprobePath),
    options.spherical ? Promise.resolve(undefined) : inspectDjiOrSphericalContainer(options.sourcePath),
  ]);
  if (!probe.hasVideo || !probe.width || !probe.height) {
    throw new Error(`找不到可解碼的 DJI 視訊軌道：${options.sourcePath}`);
  }

  const spherical = options.spherical ?? container?.spherical;
  const isSbs = spherical?.projection === "dual_fisheye_sbs" || (probe.videoStreamCount === 1 && probe.width >= probe.height * 1.8);
  const lensSrcWidth = isSbs ? Math.floor(probe.width / 2) : probe.width;
  const lensSrcHeight = probe.height;
  const hasCalibratedLenses = Boolean(spherical?.lenses);
  const lenses = spherical?.lenses ?? NOMINAL_OSMO_360_LENSES;

  const defaultHeight = profile === "proxy" ? Math.min(720, lensSrcHeight) : Math.min(3840, lensSrcHeight);
  const outputHeight = evenDimension(options.outputHeight ?? defaultHeight, 128, 4096);
  const outputWidth = evenDimension(options.outputWidth ?? outputHeight * 2, 256, 8192);
  const seamBlendDegrees = options.seamBlendDegrees ?? 6;

  // Optional mean IMU horizon leveling when horizonLock is requested and IMU telemetry exists.
  let horizonPitchOffset = 0;
  let horizonRollOffset = 0;
  let horizonLocked = false;
  if (options.horizonLock) {
    const imuSamples = await extractDjiOsvImuSamples(options.sourcePath, 600).catch(() => []);
    if (imuSamples.length > 0) {
      horizonPitchOffset = imuSamples.reduce((sum, s) => sum + s.pitchDegrees, 0) / imuSamples.length;
      horizonRollOffset = imuSamples.reduce((sum, s) => sum + s.rollDegrees, 0) / imuSamples.length;
      horizonLocked = Math.abs(horizonPitchOffset) > 0.05 || Math.abs(horizonRollOffset) > 0.05;
    }
  }

  const workspace = await mkdtemp(join(tmpdir(), "editkin-dji-stitch-"));
  const requested = resolve(options.outputPath);
  await mkdir(dirname(requested), { recursive: true });
  const tempOutput = join(dirname(requested), `.${basename(requested)}.${process.pid}.stitching.mp4`);

  try {
    const maps = await generateDjiDualFisheyeStitchMaps(
      workspace,
      lenses,
      lensSrcWidth,
      lensSrcHeight,
      outputWidth,
      outputHeight,
      seamBlendDegrees,
    );

    const rearStream = spherical?.rearStreamIndex ?? 0;
    const frontStream = spherical?.frontStreamIndex ?? 1;
    const hasTwoStreams = !isSbs && (probe.videoStreamCount ?? 1) >= 2;

    const filterParts: string[] = [];
    if (hasTwoStreams) {
      filterParts.push(`[0:v:${rearStream}]format=rgb24[v_rear_in]`);
      filterParts.push(`[0:v:${frontStream}]format=rgb24[v_front_in]`);
    } else if (isSbs) {
      filterParts.push(`[0:v:0]split=2[sbs_a][sbs_b]`);
      filterParts.push(`[sbs_a]crop=${lensSrcWidth}:${lensSrcHeight}:0:0,format=rgb24[v_rear_in]`);
      filterParts.push(`[sbs_b]crop=${lensSrcWidth}:${lensSrcHeight}:${lensSrcWidth}:0,format=rgb24[v_front_in]`);
    } else {
      // Single-stream fallback: reuse stream 0 for both lenses if synthetic/incomplete test file has 1 stream.
      filterParts.push(`[0:v:0]split=2[v_rear_raw][v_front_raw]`);
      filterParts.push(`[v_rear_raw]format=rgb24[v_rear_in]`);
      filterParts.push(`[v_front_raw]format=rgb24[v_front_in]`);
    }

    filterParts.push(`[v_rear_in][1:v][2:v]remap=format=color,format=gbrp[eq_rear]`);
    filterParts.push(`[v_front_in][3:v][4:v]remap=format=color,format=gbrp[eq_front]`);
    filterParts.push(`[5:v]format=gbrp[seam_mask]`);
    filterParts.push(`[eq_rear][eq_front][seam_mask]maskedmerge[stitched_raw]`);

    const postFilters: string[] = [];
    if (horizonLocked) {
      const p = Number((-horizonPitchOffset).toFixed(4));
      const r = Number((-horizonRollOffset).toFixed(4));
      postFilters.push(`v360=input=equirect:output=equirect:pitch=${p}:roll=${r}:interp=lanczos`);
    }
    postFilters.push("format=yuv420p");
    filterParts.push(`[stitched_raw]${postFilters.join(",")}[vout]`);

    const inputSeekArgs: string[] = [];
    if (options.startSeconds !== undefined && options.startSeconds > 0) {
      inputSeekArgs.push("-ss", String(Number(options.startSeconds.toFixed(6))));
    }
    if (options.durationSeconds !== undefined && options.durationSeconds > 0) {
      inputSeekArgs.push("-t", String(Number(options.durationSeconds.toFixed(6))));
    }

    const encodeArgs = profile === "proxy"
      ? ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p"]
      : ["-c:v", "libx264", "-preset", "fast", "-crf", "17", "-pix_fmt", "yuv420p"];

    const args = [
      "-y", "-hide_banner", "-loglevel", "error",
      ...inputSeekArgs, "-i", options.sourcePath,
      "-i", maps.rearXPath,
      "-i", maps.rearYPath,
      "-i", maps.frontXPath,
      "-i", maps.frontYPath,
      "-i", maps.blendMaskPath,
      "-filter_complex", filterParts.join(";"),
      "-map", "[vout]",
      ...(probe.hasAudio ? ["-map", "0:a:0?", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2"] : ["-an"]),
      ...encodeArgs,
      "-movflags", "+faststart",
      tempOutput,
    ];

    await runProcess(ffmpegPath, args, timeoutMs);
    await injectSpatialMediaV1Metadata(tempOutput);
    const outProbe = await probeMedia(tempOutput, ffprobePath);
    if (!outProbe.hasVideo) throw new Error("DJI .OSV 拼接後的輸出檔沒有有效視訊軌");
    await rm(requested, { force: true });
    await rename(tempOutput, requested);
    return {
      outputPath: requested,
      width: outProbe.width ?? outputWidth,
      height: outProbe.height ?? outputHeight,
      duration: outProbe.duration,
      cameraModel: spherical?.cameraModel,
      usedCalibration: hasCalibratedLenses ? "camd" : "nominal",
      horizonLocked,
      cacheHit: false,
    };
  } finally {
    await rm(tempOutput, { force: true });
    await rm(workspace, { recursive: true, force: true });
  }
}

/**
 * Ensures a DJI `.OSV` (or `.LRF`) dual-fisheye asset has a content-addressed stitched
 * 2:1 equirectangular intermediate on disk for editing/rendering.
 */
export async function ensureCachedDjiOsvEquirectangular(
  sourcePath: string,
  cacheRoot: string,
  options: Omit<DjiOsvStitchOptions, "sourcePath" | "outputPath"> = {},
): Promise<DjiOsvStitchResult> {
  assertLocalMediaPath(sourcePath);
  const sha = await sha256File(sourcePath);
  const profile = options.profile ?? "master";
  const seam = options.seamBlendDegrees ?? 6;
  const horizon = options.horizonLock ? "hl1" : "hl0";
  const sizeKey = `${options.outputWidth ?? "auto"}x${options.outputHeight ?? "auto"}`;
  const key = createHash("sha256").update([sha, profile, seam, horizon, sizeKey, "v1"].join("|")).digest("hex").slice(0, 24);
  const targetDir = join(cacheRoot, "dji-osv-stitched", key);
  const targetPath = join(targetDir, "stitched-equirect.mp4");
  try {
    await access(targetPath);
    const existing = await probeMedia(targetPath, options.ffprobePath ?? "ffprobe");
    if (existing.hasVideo && existing.width && existing.height && existing.duration > 0) {
      return {
        outputPath: targetPath,
        width: existing.width,
        height: existing.height,
        duration: existing.duration,
        cameraModel: options.spherical?.cameraModel,
        usedCalibration: options.spherical?.lenses ? "camd" : "nominal",
        horizonLocked: Boolean(options.horizonLock),
        cacheHit: true,
      };
    }
  } catch {
    // Cache miss; stitch now.
  }
  return stitchDjiOsvToEquirectangular({ ...options, sourcePath, outputPath: targetPath });
}
