import { basename } from "node:path";
import type { EditorCommand } from "../domain/commandTypes";
import {
  DEFAULT_SPHERICAL_360,
  spherical360FromPreset,
  type MediaAsset,
  type MediaColorMetadata,
  type MediaSphericalMetadata,
  type Spherical360Keyframe,
  type Spherical360PresetId,
  type Spherical360Settings,
  type SphericalOutputProjection,
  type TimelineClip,
} from "../domain/types";
import type { MediaProbe } from "../render/ffmpegContracts";
import { extractDjiOsvImuSamples, inspectDjiOrSphericalContainer } from "../render/djiOsvParser";
import { ensureCachedDjiOsvEquirectangular, stitchDjiOsvToEquirectangular, type DjiOsvStitchOptions, type DjiOsvStitchResult } from "../render/djiOsvStitch";
import { inspectMedia } from "./inspectMedia";

export interface Dji360InspectionReport {
  path: string;
  duration: number;
  width?: number;
  height?: number;
  videoStreamCount?: number;
  hasAudio: boolean;
  codecName?: string;
  bitsPerRawSample?: number;
  cameraModel?: string;
  firmwareVersion?: string;
  djiColorMode?: "default" | "dlog_m" | "hlg";
  hasCamdBox: boolean;
  hasImuTelemetry: boolean;
  companionLrfUri?: string;
  spherical?: MediaSphericalMetadata;
  recommendedColorInterpretation: MediaColorMetadata["interpretation"];
  recommendedAction: "stitch_and_reframe" | "reframe_360" | "standard_flat_clip";
}

export function recommendedColorFromProbe(probe: Pick<MediaProbe, "djiColorMode" | "colorPrimaries" | "colorTransfer" | "colorMatrix" | "colorRange">): MediaColorMetadata {
  const interpretation: MediaColorMetadata["interpretation"] = probe.djiColorMode === "dlog_m"
    ? "dji_dlog"
    : probe.djiColorMode === "hlg"
      ? "hlg"
      : "auto";
  return {
    interpretation,
    ...(probe.colorPrimaries ? { primaries: probe.colorPrimaries } : {}),
    ...(probe.colorTransfer ? { transfer: probe.colorTransfer } : {}),
    ...(probe.colorMatrix ? { matrix: probe.colorMatrix } : {}),
    ...(probe.colorRange ? { range: probe.colorRange } : {}),
  };
}

/**
 * Builds a complete `MediaAsset` from an `inspectMedia` probe, automatically populating
 * DJI `.OSV` / 360° spherical metadata and DJI D-Log M / HLG color interpretation
 * (supports Osmo 360, Osmo Nano, Osmo Action 6, and stitched 2:1 360° MP4).
 */
export function buildMediaAssetFromProbe(
  filePath: string,
  probe: MediaProbe,
  options: { id: string; kind: MediaAsset["kind"]; name?: string },
): MediaAsset {
  const color = recommendedColorFromProbe(probe);
  const hasColorMeta = color.interpretation !== "auto" || Boolean(color.primaries || color.transfer || color.matrix || color.range);
  return {
    id: options.id,
    name: options.name ?? basename(filePath),
    kind: options.kind,
    uri: filePath,
    duration: options.kind === "image" ? 5 : probe.duration,
    width: probe.width,
    height: probe.height,
    ...(probe.spherical ? { spherical: probe.spherical } : {}),
    ...(hasColorMeta ? { color } : {}),
  };
}

/** Full inspection of DJI .OSV, .LRF, DJI Osmo Nano/Action 6 MP4, or stitched 360° MP4 media. */
export async function inspectDji360Media(filePath: string, ffprobePath?: string): Promise<Dji360InspectionReport> {
  const probe = await inspectMedia(filePath, ffprobePath);
  const container = await inspectDjiOrSphericalContainer(filePath, probe.videoStreamCount ?? 1);
  const spherical = probe.spherical ?? container.spherical;
  const color = recommendedColorFromProbe(probe);
  const recommendedAction: Dji360InspectionReport["recommendedAction"] =
    spherical?.projection === "dji_osv_dual_fisheye" || spherical?.projection === "dual_fisheye_sbs"
      ? "stitch_and_reframe"
      : spherical?.projection === "equirectangular"
        ? "reframe_360"
        : "standard_flat_clip";

  return {
    path: filePath,
    duration: probe.duration,
    width: probe.width,
    height: probe.height,
    videoStreamCount: probe.videoStreamCount,
    hasAudio: probe.hasAudio,
    codecName: probe.codecName,
    bitsPerRawSample: probe.bitsPerRawSample,
    cameraModel: probe.cameraModel ?? container.cameraModel,
    firmwareVersion: container.firmwareVersion,
    djiColorMode: probe.djiColorMode ?? container.djiColorMode,
    hasCamdBox: container.hasCamdBox,
    hasImuTelemetry: container.hasImuTelemetry,
    companionLrfUri: container.companionLrfUri,
    spherical,
    recommendedColorInterpretation: color.interpretation,
    recommendedAction,
  };
}

export async function prepareDjiOsvEquirectangular(
  options: DjiOsvStitchOptions,
): Promise<DjiOsvStitchResult> {
  return stitchDjiOsvToEquirectangular(options);
}

export async function ensureDjiOsvCachedEquirectangular(
  sourcePath: string,
  cacheRoot: string,
  options?: Omit<DjiOsvStitchOptions, "sourcePath" | "outputPath">,
): Promise<DjiOsvStitchResult> {
  return ensureCachedDjiOsvEquirectangular(sourcePath, cacheRoot, options);
}

export async function readDjiOsvImuHorizonPreview(filePath: string, maxSamples = 600) {
  return extractDjiOsvImuSamples(filePath, maxSamples);
}

export interface ConfigureClip360ReframeInput {
  clipId: string;
  enabled?: boolean;
  presetId?: Spherical360PresetId;
  outputProjection?: SphericalOutputProjection;
  yawDegrees?: number;
  pitchDegrees?: number;
  rollDegrees?: number;
  fovDegrees?: number;
  horizonLock?: boolean;
  stitchSeamBlendDegrees?: number;
  keyframes?: Spherical360Keyframe[];
}

export function buildClip360ReframeCommand(
  input: ConfigureClip360ReframeInput,
  existing?: TimelineClip["spherical360"],
): EditorCommand {
  if (input.enabled === false) {
    return { type: "set_clip_spherical_360", clipId: input.clipId, settings: undefined };
  }
  const base: Spherical360Settings = input.presetId
    ? spherical360FromPreset(input.presetId, existing)
    : existing
      ? structuredClone(existing)
      : structuredClone(DEFAULT_SPHERICAL_360);

  const settings: Spherical360Settings = {
    ...base,
    enabled: input.enabled ?? true,
    ...(input.outputProjection !== undefined ? { outputProjection: input.outputProjection } : {}),
    ...(input.yawDegrees !== undefined ? { yawDegrees: input.yawDegrees } : {}),
    ...(input.pitchDegrees !== undefined ? { pitchDegrees: input.pitchDegrees } : {}),
    ...(input.rollDegrees !== undefined ? { rollDegrees: input.rollDegrees } : {}),
    ...(input.fovDegrees !== undefined ? { fovDegrees: input.fovDegrees } : {}),
    ...(input.horizonLock !== undefined ? { horizonLock: input.horizonLock } : {}),
    ...(input.stitchSeamBlendDegrees !== undefined ? { stitchSeamBlendDegrees: input.stitchSeamBlendDegrees } : {}),
    ...(input.keyframes !== undefined ? { keyframes: structuredClone(input.keyframes).sort((a, b) => a.time - b.time) } : {}),
  };
  return { type: "set_clip_spherical_360", clipId: input.clipId, settings };
}
