import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  evaluateSpherical360Pose,
  wrapDegrees180,
  type Spherical360Settings,
  type SphericalOutputProjection,
} from "../domain/spherical360";

const FFMPEG_PROJECTION_MAP: Record<SphericalOutputProjection, string> = {
  rectilinear: "flat",
  stereographic: "sg",
  fisheye: "fisheye",
  pannini: "pannini",
  equirectangular: "equirect",
};

function fmt(value: number): string {
  const fixed = Number(value.toFixed(4));
  return Object.is(fixed, -0) ? "0" : String(fixed);
}

function escapeSendcmdPath(filePath: string): string {
  return filePath.replaceAll("\\", "/").replaceAll(":", "\\:").replaceAll("'", "\\'");
}

export interface Spherical360FfmpegPlan {
  filters: string[];
  sendcmdContent?: string;
  v360InstanceName: string;
}

/**
 * Builds the FFmpeg `v360` filter (and optional per-frame `sendcmd` script for animated
 * yaw/pitch/roll/FOV keyframes) that reframes a 2:1 Equirectangular 360° source onto the
 * target output canvas.
 */
export function buildSpherical360FfmpegPlan(
  settings: Spherical360Settings,
  outputWidth: number,
  outputHeight: number,
  fps: number,
  clipDuration: number,
  instanceId: string,
  sendcmdFilePath?: string,
): Spherical360FfmpegPlan {
  const outputProj = FFMPEG_PROJECTION_MAP[settings.outputProjection];
  const initial = evaluateSpherical360Pose(settings, 0, fps);
  const v360Name = `v360@${instanceId}`;
  const fovPart = settings.outputProjection === "equirectangular"
    ? ""
    : `:h_fov=${fmt(initial.fovDegrees)}`;
  const v360Filter = `${v360Name}=input=equirect:output=${outputProj}:w=${outputWidth}:h=${outputHeight}:yaw=${fmt(wrapDegrees180(initial.yawDegrees))}:pitch=${fmt(initial.pitchDegrees)}:roll=${fmt(initial.rollDegrees)}${fovPart}:interp=lanczos`;

  if (!settings.keyframes.length || !sendcmdFilePath) {
    return { filters: [v360Filter], v360InstanceName: v360Name };
  }

  const totalFrames = Math.max(1, Math.ceil(clipDuration * fps));
  const lines: string[] = [];
  for (let frame = 0; frame < totalFrames; frame += 1) {
    const tStart = frame / fps;
    const tEnd = frame === totalFrames - 1 ? clipDuration + 1 : (frame + 1) / fps;
    const pose = evaluateSpherical360Pose(settings, tStart, fps);
    const cmds = [
      `${v360Name} yaw ${fmt(wrapDegrees180(pose.yawDegrees))}`,
      `${v360Name} pitch ${fmt(pose.pitchDegrees)}`,
      `${v360Name} roll ${fmt(pose.rollDegrees)}`,
      ...(settings.outputProjection === "equirectangular" ? [] : [`${v360Name} h_fov ${fmt(pose.fovDegrees)}`]),
    ];
    lines.push(`${fmt(tStart)}-${fmt(tEnd)} [enter] ${cmds.join(", ")};`);
  }
  const sendcmdContent = `${lines.join("\n")}\n`;
  return {
    filters: [`sendcmd=f='${escapeSendcmdPath(sendcmdFilePath)}'`, v360Filter],
    sendcmdContent,
    v360InstanceName: v360Name,
  };
}

export async function writeSpherical360SendcmdFile(
  workspace: string,
  instanceId: string,
  settings: Spherical360Settings,
  outputWidth: number,
  outputHeight: number,
  fps: number,
  clipDuration: number,
): Promise<Spherical360FfmpegPlan> {
  const cmdPath = settings.keyframes.length > 0 ? join(workspace, `${instanceId}.cmd`) : undefined;
  const plan = buildSpherical360FfmpegPlan(settings, outputWidth, outputHeight, fps, clipDuration, instanceId, cmdPath);
  if (cmdPath && plan.sendcmdContent) {
    await writeFile(cmdPath, plan.sendcmdContent, "utf8");
  }
  return plan;
}
