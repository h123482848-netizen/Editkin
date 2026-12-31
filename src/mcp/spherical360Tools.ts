import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { findClip, summarizeProject } from "../domain/editGraph";
import {
  buildClip360ReframeCommand,
  inspectDji360Media,
  prepareDjiOsvEquirectangular,
} from "../application/spherical360Service";
import { errorResult, textResult } from "./toolRuntime";
import { applyProjectCommands, readProject, resolveRenderPath, resolveWorkspaceMediaPath } from "./storage";

const easingEnum = z.enum(["linear", "hold", "ease_in", "ease_out", "ease_in_out", "spring_soft"]);

export function registerSpherical360Tools(server: McpServer): void {
  server.registerTool("inspect_dji_360_media", {
    description: "檢查工作區內的 DJI Osmo 360 (.OSV/.LRF)、Osmo Nano、Action 6 或 2:1 全景 360° MP4，回傳鏡頭校準、IMU 姿態、D-Log M 色彩與球面中繼資料。",
    inputSchema: z.object({
      mediaPath: z.string().describe("相對或位於 EDITKIN_WORKSPACE 內的影片路徑（支援 .OSV/.LRF/.MP4/.MOV）"),
    }),
  }, async ({ mediaPath }) => {
    try {
      const resolved = await resolveWorkspaceMediaPath(mediaPath);
      const report = await inspectDji360Media(resolved, process.env.EDITKIN_FFPROBE_PATH ?? process.env.HAO_FFPROBE_PATH);
      return textResult({ status: "GREEN", ...report });
    } catch (error) {
      return errorResult(error);
    }
  });

  server.registerTool("stitch_dji_osv_media", {
    description: "將 DJI Osmo 360 原生 .OSV（或 .LRF）雙魚眼檔案，以內嵌 Kannala-Brandt 鏡頭校準與接縫羽化拼接為標準 2:1 等距柱狀 360° MP4（自動寫入 Google Spatial Media v1 球面標記）。",
    inputSchema: z.object({
      sourcePath: z.string().describe("來源 .OSV 或 .LRF 檔案路徑（限 EDITKIN_WORKSPACE 內）"),
      outputPath: z.string().describe("輸出 2:1 全景 .mp4 路徑（限 EDITKIN_WORKSPACE 內）"),
      outputWidth: z.number().int().min(256).max(8192).optional(),
      outputHeight: z.number().int().min(128).max(4096).optional(),
      seamBlendDegrees: z.number().min(0).max(30).default(6),
      horizonLock: z.boolean().default(true),
      profile: z.enum(["master", "proxy"]).default("master"),
    }),
  }, async ({ sourcePath, outputPath, outputWidth, outputHeight, seamBlendDegrees, horizonLock, profile }) => {
    try {
      const resolvedSource = await resolveWorkspaceMediaPath(sourcePath);
      const resolvedOutput = await resolveRenderPath(outputPath);
      const result = await prepareDjiOsvEquirectangular({
        sourcePath: resolvedSource,
        outputPath: resolvedOutput,
        outputWidth,
        outputHeight,
        seamBlendDegrees,
        horizonLock,
        profile,
        ffmpegPath: process.env.EDITKIN_FFMPEG_PATH ?? process.env.HAO_FFMPEG_PATH,
        ffprobePath: process.env.EDITKIN_FFPROBE_PATH ?? process.env.HAO_FFPROBE_PATH,
      });
      return textResult({ status: "GREEN", ...result });
    } catch (error) {
      return errorResult(error);
    }
  });

  server.registerTool("configure_clip_360_reframe", {
    description: "透過標準 EditGraph 指令設定片段的 360° 全景取景（預設視角、投影模式、Yaw/Pitch/Roll/FOV、陀螺儀水平鎖定與多組關鍵幀運鏡）。",
    inputSchema: z.object({
      projectPath: z.string(),
      clipId: z.string(),
      expectedRevision: z.number().int().nonnegative().optional(),
      enabled: z.boolean().optional(),
      presetId: z.enum(["front_normal", "action_wide", "selfie_rear", "tiny_planet", "fpv_fisheye", "pannini_wide", "equirect_360"]).optional(),
      outputProjection: z.enum(["rectilinear", "stereographic", "fisheye", "pannini", "equirectangular"]).optional(),
      yawDegrees: z.number().min(-360).max(360).optional(),
      pitchDegrees: z.number().min(-90).max(90).optional(),
      rollDegrees: z.number().min(-180).max(180).optional(),
      fovDegrees: z.number().min(20).max(150).optional(),
      horizonLock: z.boolean().optional(),
      stitchSeamBlendDegrees: z.number().min(0).max(30).optional(),
      keyframes: z.array(z.strictObject({
        id: z.string().min(1).max(160),
        time: z.number().nonnegative(),
        yawDegrees: z.number().min(-360).max(360),
        pitchDegrees: z.number().min(-90).max(90),
        rollDegrees: z.number().min(-180).max(180),
        fovDegrees: z.number().min(20).max(150),
        easing: easingEnum,
      })).max(64).optional(),
    }),
  }, async ({ projectPath, expectedRevision, ...input }) => {
    try {
      const current = await readProject(projectPath);
      const clip = findClip(current, input.clipId);
      const command = buildClip360ReframeCommand(input, clip.spherical360);
      const updated = await applyProjectCommands(projectPath, [command], expectedRevision ?? current.revision);
      const nextClip = findClip(updated, input.clipId);
      return textResult({
        status: "GREEN",
        revision: updated.revision,
        clipId: nextClip.id,
        spherical360: nextClip.spherical360 ?? null,
        summary: summarizeProject(updated),
      });
    } catch (error) {
      return errorResult(error);
    }
  });
}
