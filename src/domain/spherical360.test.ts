import { describe, expect, it } from "vitest";
import { applyCommand } from "./commands";
import { createDemoProject } from "./demo";
import { editorCommandSchema, projectSchema } from "./schema";
import {
  DEFAULT_SPHERICAL_360,
  djiWorldToLensMat3,
  evaluateSpherical360Pose,
  kannalaBrandtRadius,
  NOMINAL_OSMO_360_LENSES,
  quaternionToMat3,
  spherical360FromPreset,
} from "./spherical360";

describe("spherical360 domain", () => {
  it("evaluates static and keyframed 360 poses across easings", () => {
    const settings = {
      ...structuredClone(DEFAULT_SPHERICAL_360),
      yawDegrees: 0,
      pitchDegrees: 0,
      rollDegrees: 0,
      fovDegrees: 95,
      keyframes: [
        { id: "kf-1", time: 2, yawDegrees: 180, pitchDegrees: -30, rollDegrees: 10, fovDegrees: 125, easing: "linear" as const },
        { id: "kf-2", time: 4, yawDegrees: 360, pitchDegrees: 0, rollDegrees: 0, fovDegrees: 95, easing: "ease_in_out" as const },
      ],
    };
    expect(evaluateSpherical360Pose(settings, 0, 30)).toEqual({ yawDegrees: 0, pitchDegrees: 0, rollDegrees: 0, fovDegrees: 95 });
    const mid = evaluateSpherical360Pose(settings, 1, 30);
    expect(mid.yawDegrees).toBeCloseTo(90, 4);
    expect(mid.pitchDegrees).toBeCloseTo(-15, 4);
    expect(mid.fovDegrees).toBeCloseTo(110, 4);
    const end = evaluateSpherical360Pose(settings, 4, 30);
    expect(end.yawDegrees).toBeCloseTo(360, 4);
    expect(end.fovDegrees).toBeCloseTo(95, 4);
  });

  it("applies set_asset_spherical and set_clip_spherical_360 through EditGraph commands and Zod schemas", () => {
    const base = createDemoProject();
    const asset = base.assets[0]!;
    const clip = base.tracks[0]!.clips[0]!;
    const sphericalAssetCmd = {
      type: "set_asset_spherical" as const,
      assetId: asset.id,
      spherical: {
        schema: "editkin.spherical-media/v1" as const,
        projection: "dji_osv_dual_fisheye" as const,
        stereoMode: "mono" as const,
        cameraModel: "Osmo 360",
        colorMode: "dlog_m" as const,
        detectedBy: "dji_osv_camd" as const,
        hasImuTelemetry: true,
        lenses: structuredClone(NOMINAL_OSMO_360_LENSES) as [typeof NOMINAL_OSMO_360_LENSES[0], typeof NOMINAL_OSMO_360_LENSES[1]],
      },
    };
    expect(editorCommandSchema.parse(sphericalAssetCmd)).toBeTruthy();
    const withSphericalAsset = applyCommand(base, sphericalAssetCmd);
    const reframeCmd = {
      type: "set_clip_spherical_360" as const,
      clipId: clip.id,
      settings: {
        ...spherical360FromPreset("tiny_planet"),
        keyframes: [
          { id: "k1", time: 0.5, yawDegrees: 45, pitchDegrees: -45, rollDegrees: 0, fovDegrees: 120, easing: "ease_in_out" as const },
          { id: "k2", time: 2.0, yawDegrees: 180, pitchDegrees: 0, rollDegrees: 0, fovDegrees: 95, easing: "ease_out" as const },
        ],
      },
    };
    expect(editorCommandSchema.parse(reframeCmd)).toBeTruthy();
    const updated = applyCommand(withSphericalAsset, reframeCmd);
    expect(projectSchema.parse(updated).assets[0]?.spherical?.cameraModel).toBe("Osmo 360");
    expect(updated.tracks[0]?.clips[0]?.spherical360?.outputProjection).toBe("stereographic");

    // Splitting the clip preserves and rebases 360° keyframes cleanly across both halves.
    const split = applyCommand(updated, { type: "split_clip", clipId: clip.id, at: 1.0, newClipId: "clip-right" });
    const leftClip = split.tracks[0]!.clips.find((c) => c.id === clip.id)!;
    const rightClip = split.tracks[0]!.clips.find((c) => c.id === "clip-right")!;
    expect(leftClip.spherical360?.keyframes.map((kf) => kf.time)).toEqual([0.5, 1.0]);
    expect(rightClip.spherical360?.keyframes.map((kf) => kf.time)).toEqual([1.0]);
    expect(rightClip.spherical360?.yawDegrees).toBeGreaterThan(45);
    expect(rightClip.spherical360?.yawDegrees).toBeLessThan(180);

    // Trimming start and end rebases remaining 360° keyframes safely.
    const trimmed = applyCommand(updated, { type: "trim_clip_start", clipId: clip.id, seconds: 0.5 });
    expect(trimmed.tracks[0]!.clips[0]!.spherical360?.keyframes.map((kf) => kf.time)).toEqual([1.5]);
  });

  it("rejects stereoscopic 360 and incompatible floatingFrame + spherical360 combinations", () => {
    const base = createDemoProject();
    const asset = base.assets[0]!;
    const clip = base.tracks[0]!.clips[0]!;
    expect(() => applyCommand(base, {
      type: "set_asset_spherical",
      assetId: asset.id,
      spherical: {
        schema: "editkin.spherical-media/v1",
        projection: "equirectangular",
        stereoMode: "top_bottom",
        detectedBy: "spherical_metadata",
      },
    })).toThrow(/立體全景/);

    const with360 = applyCommand(base, {
      type: "set_clip_spherical_360",
      clipId: clip.id,
      settings: structuredClone(DEFAULT_SPHERICAL_360),
    });
    expect(() => applyCommand(with360, {
      type: "set_clip_floating_frame",
      clipId: clip.id,
      frame: { schema: "editkin.floating-video-frame/v1", style: "prism", size: 0.6, yawDegrees: 12, pitchDegrees: -4 },
    })).toThrow(/360°/);
  });

  it("computes Kannala-Brandt fisheye radius and orthonormal lens matrices", () => {
    expect(kannalaBrandtRadius(0, 0.08, -0.03, 0.02, -0.01, 0.001)).toBe(0);
    expect(kannalaBrandtRadius(Math.PI / 2, 0, 0, 0, 0, 0)).toBeCloseTo(Math.PI / 2, 6);
    const mat = djiWorldToLensMat3(0, 90, 0);
    expect(mat[2][0]).toBeCloseTo(1, 6);
    expect(mat[2][1]).toBeCloseTo(0, 6);
    expect(mat[2][2]).toBeCloseTo(0, 6);
    const id = quaternionToMat3([1, 0, 0, 0]);
    expect(id[0][0]).toBeCloseTo(1, 6);
    expect(id[1][1]).toBeCloseTo(1, 6);
    expect(id[2][2]).toBeCloseTo(1, 6);
  });
});
