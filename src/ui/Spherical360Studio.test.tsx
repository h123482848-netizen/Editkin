import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createDemoProject } from "../domain/demo";
import { DEFAULT_SPHERICAL_360 } from "../domain/types";
import Spherical360Studio from "./Spherical360Studio";
import Spherical360PreviewMedia from "./Spherical360PreviewMedia";

describe("Spherical360 UI components", () => {
  it("renders DJI Osmo 360 badges, presets, sliders, and keyframe controls in Spherical360Studio", () => {
    const project = createDemoProject();
    const asset = {
      ...project.assets[0]!,
      name: "DJI_20261230_0001_D.OSV",
      spherical: {
        schema: "editkin.spherical-media/v1" as const,
        projection: "dji_osv_dual_fisheye" as const,
        stereoMode: "mono" as const,
        cameraModel: "Osmo 360",
        colorMode: "dlog_m" as const,
        detectedBy: "dji_osv_camd" as const,
        hasImuTelemetry: true,
      },
    };
    const clip = {
      ...project.tracks[0]!.clips[0]!,
      spherical360: {
        ...structuredClone(DEFAULT_SPHERICAL_360),
        yawDegrees: 45,
        pitchDegrees: -12,
        fovDegrees: 110,
      },
    };
    const html = renderToStaticMarkup(
      <Spherical360Studio
        asset={asset}
        clip={clip}
        playhead={0.5}
        projectFps={30}
        onChange={vi.fn()}
      />,
    );
    expect(html).toContain("Osmo 360");
    expect(html).toContain("D-Log M");
    expect(html).toContain("含 IMU 姿態");
    expect(html).toContain("小行星視角");
    expect(html).toContain("陀螺儀水平鎖定");
    expect(html).toContain("雙魚眼接縫羽化");
    expect(html).toContain("記錄 360° 運鏡");
  });

  it("renders Spherical360PreviewMedia with pose data attributes", () => {
    const project = createDemoProject();
    const html = renderToStaticMarkup(
      <Spherical360PreviewMedia
        asset={project.assets[0]!}
        source="fixture-360.mp4"
        settings={{ ...structuredClone(DEFAULT_SPHERICAL_360), yawDegrees: 120, pitchDegrees: -15, fovDegrees: 105 }}
        localTime={0}
        projectFps={30}
        projectWidth={1920}
        projectHeight={1080}
      />,
    );
    expect(html).toContain('data-testid="preview-spherical-360"');
    expect(html).toContain('data-spherical-yaw="120.0"');
    expect(html).toContain('data-spherical-pitch="-15.0"');
    expect(html).toContain('data-spherical-fov="105.0"');
  });
});
