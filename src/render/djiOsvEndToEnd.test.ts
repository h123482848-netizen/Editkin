import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { inspectMedia } from "../application/inspectMedia";
import { applyCommand } from "../domain/commands";
import { createEmptyProject } from "../domain/editGraph";
import { DEFAULT_COLOR, DEFAULT_SPHERICAL_360, DEFAULT_TRANSFORM } from "../domain/types";
import { buildSyntheticDjiCamdBox } from "./djiOsvFixture.testHelper";
import { inspectDjiOrSphericalContainer } from "./djiOsvParser";
import { stitchDjiOsvToEquirectangular } from "./djiOsvStitch";
import { renderProject } from "./ffmpeg";
import { probeMedia, runProcess } from "./mediaProcess";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0
  && spawnSync("ffprobe", ["-version"], { stdio: "ignore" }).status === 0;

async function sampleCenterRgb(mp4Path: string, seekSeconds: number): Promise<[number, number, number]> {
  const { stdout } = await runProcess("ffmpeg", [
    "-v", "error", "-ss", String(seekSeconds), "-i", mp4Path,
    "-frames:v", "1", "-vf", "crop=4:4:(iw-4)/2:(ih-4)/2,scale=1:1",
    "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
  ], 15_000);
  // Use hex via framemd5 or read raw file instead of utf8 stdout for binary safety.
  void stdout;
  const dir = await mkdtemp(join(tmpdir(), "editkin-rgb-"));
  try {
    const rawPath = join(dir, "px.rgb");
    await runProcess("ffmpeg", [
      "-y", "-v", "error", "-ss", String(seekSeconds), "-i", mp4Path,
      "-frames:v", "1", "-vf", "crop=8:8:(iw-8)/2:(ih-8)/2,scale=1:1",
      "-f", "rawvideo", "-pix_fmt", "rgb24", rawPath,
    ], 15_000);
    const bytes = await readFile(rawPath);
    return [bytes[0] ?? 0, bytes[1] ?? 0, bytes[2] ?? 0];
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe.skipIf(!hasFfmpeg)("DJI .OSV & 360° end-to-end FFmpeg pipeline", () => {
  it("inspects, stitches dual-fisheye .OSV, reframes with keyframes, and stamps 360° equirectangular export", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "editkin-dji-e2e-"));
    try {
      // 1. Synthesize a genuine dual-video-stream .OSV file:
      //    Stream 0 (rear lens): solid red (#e62828) 256x256
      //    Stream 1 (front lens): solid green (#28dc3c) 256x256
      //    Stream 2 (audio): 440Hz sine 48kHz stereo
      //    Appended top-level `camd` box with calibrated Osmo 360 DewarpParams + D-Log M + IMU!
      const rawTwoStreamMp4 = join(workspace, "base.mp4");
      const osvPath = join(workspace, "DJI_OSMO360_TEST.OSV");
      await runProcess("ffmpeg", [
        "-y", "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-i", "color=c=0xe62828:s=256x256:r=24:d=1.5",
        "-f", "lavfi", "-i", "color=c=0x28dc3c:s=256x256:r=24:d=1.5",
        "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1.5",
        "-map", "0:v:0", "-map", "1:v:0", "-map", "2:a:0",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k",
        rawTwoStreamMp4,
      ], 30_000);
      const mp4Bytes = await readFile(rawTwoStreamMp4);
      const camdBox = buildSyntheticDjiCamdBox({ model: "Osmo 360", colorMode: 19 });
      await writeFile(osvPath, Buffer.concat([mp4Bytes, camdBox]));

      // 2. Inspect .OSV via inspectMedia
      const probe = await inspectMedia(osvPath);
      expect(probe.hasVideo).toBe(true);
      expect(probe.videoStreamCount).toBe(2);
      expect(probe.hasAudio).toBe(true);
      expect(probe.cameraModel).toBe("Osmo 360");
      expect(probe.djiColorMode).toBe("dlog_m");
      expect(probe.spherical?.projection).toBe("dji_osv_dual_fisheye");
      expect(probe.spherical?.lenses).toHaveLength(2);

      // 3. Stitch .OSV directly to 2:1 Equirectangular MP4 with Spatial Media v1 metadata
      const stitchedPath = join(workspace, "stitched-360.mp4");
      const stitchResult = await stitchDjiOsvToEquirectangular({
        sourcePath: osvPath,
        outputPath: stitchedPath,
        spherical: probe.spherical,
        outputWidth: 512,
        outputHeight: 256,
        horizonLock: true,
        profile: "proxy",
      });
      expect(stitchResult.width).toBe(512);
      expect(stitchResult.height).toBe(256);
      expect(stitchResult.usedCalibration).toBe("camd");
      const stitchedContainer = await inspectDjiOrSphericalContainer(stitchedPath, 1);
      expect(stitchedContainer.spherical?.projection).toBe("equirectangular");
      expect(stitchedContainer.spherical?.detectedBy).toBe("spherical_metadata");

      // Center of equirectangular (lon=0) should show front lens (green > red)!
      const [centerR, centerG] = await sampleCenterRgb(stitchedPath, 0.2);
      expect(centerG).toBeGreaterThan(centerR + 80);

      // 4. Full Editkin renderProject directly from native .OSV with keyframed 360° camera pan:
      //    t=0.0s: yaw=0° (looking at front lens -> green)
      //    t=1.2s: yaw=180° (looking at rear lens -> red)
      let project = createEmptyProject("DJI 360 Reframe Test", { width: 320, height: 180, fps: 24 });
      project = applyCommand(project, {
        type: "import_asset",
        asset: {
          id: "asset-osv",
          name: "DJI_OSMO360_TEST.OSV",
          kind: "video",
          uri: osvPath,
          duration: probe.duration,
          width: probe.width,
          height: probe.height,
          spherical: probe.spherical,
        },
      });
      project = applyCommand(project, {
        type: "add_clip",
        clip: {
          id: "clip-osv",
          assetId: "asset-osv",
          trackId: "video-main",
          timelineStart: 0,
          sourceStart: 0,
          duration: 1.25,
          volume: 1,
          transform: { ...DEFAULT_TRANSFORM },
          color: { ...DEFAULT_COLOR },
          keyframes: [],
          spherical360: {
            ...structuredClone(DEFAULT_SPHERICAL_360),
            enabled: true,
            outputProjection: "rectilinear",
            yawDegrees: 0,
            pitchDegrees: 0,
            rollDegrees: 0,
            fovDegrees: 90,
            horizonLock: false,
            keyframes: [
              { id: "kf-pan-end", time: 1.0, yawDegrees: 180, pitchDegrees: 0, rollDegrees: 0, fovDegrees: 90, easing: "linear" },
            ],
          },
        },
      });

      const reframedOut = join(workspace, "reframed-16x9.mp4");
      const reframedResult = await renderProject(project, reframedOut, { preferGpu: false });
      expect(reframedResult.planner).toContain("editkin-spherical-360-ffmpeg/v1");
      const reframedProbe = await probeMedia(reframedOut);
      expect(reframedProbe.width).toBe(320);
      expect(reframedProbe.height).toBe(180);
      expect(reframedProbe.hasAudio).toBe(true);

      // Verify decoded pixels: start frame faces front lens (green), end frame faces rear lens (red)!
      const [startR, startG] = await sampleCenterRgb(reframedOut, 0.05);
      const [endR, endG] = await sampleCenterRgb(reframedOut, 1.1);
      expect(startG).toBeGreaterThan(startR + 80);
      expect(endR).toBeGreaterThan(endG + 80);

      // 5. Export re-oriented 360° Equirectangular MP4 from stitched 360° input and verify Spatial Media v1 metadata!
      let eqProject = createEmptyProject("DJI 360 Equirect Output", { width: 512, height: 256, fps: 24 });
      eqProject = applyCommand(eqProject, {
        type: "import_asset",
        asset: {
          id: "asset-eq",
          name: "stitched-360.mp4",
          kind: "video",
          uri: stitchedPath,
          duration: stitchResult.duration,
          width: 512,
          height: 256,
          spherical: stitchedContainer.spherical,
        },
      });
      eqProject = applyCommand(eqProject, {
        type: "add_clip",
        clip: {
          id: "clip-eq",
          assetId: "asset-eq",
          trackId: "video-main",
          timelineStart: 0,
          sourceStart: 0,
          duration: 1.0,
          volume: 1,
          transform: { ...DEFAULT_TRANSFORM },
          color: { ...DEFAULT_COLOR },
          keyframes: [],
          spherical360: {
            ...structuredClone(DEFAULT_SPHERICAL_360),
            outputProjection: "equirectangular",
            yawDegrees: 180,
          },
        },
      });
      const eqOut = join(workspace, "exported-360.mp4");
      await renderProject(eqProject, eqOut, { preferGpu: false });
      const exportedSpherical = await inspectDjiOrSphericalContainer(eqOut, 1);
      expect(exportedSpherical.spherical?.projection).toBe("equirectangular");
      expect(exportedSpherical.spherical?.detectedBy).toBe("spherical_metadata");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }, 60_000);
});
