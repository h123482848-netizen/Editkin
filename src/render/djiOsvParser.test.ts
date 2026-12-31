import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { inspectDjiOrSphericalContainer, parseDjiCamdBuffer } from "./djiOsvParser";
import { buildSyntheticDjiCamdBox, mp4Box, pbBytes, pbString, pbVarint } from "./djiOsvFixture.testHelper";

describe("djiOsvParser", () => {
  it("parses Osmo 360 camd protobuf header, D-Log M color mode, dual DewarpParams, and IMU samples", () => {
    const camdBox = buildSyntheticDjiCamdBox();
    const parsed = parseDjiCamdBuffer(camdBox.subarray(8));
    expect(parsed.cameraModel).toBe("Osmo 360");
    expect(parsed.schemaFile).toBe("dvtm_oq101.proto");
    expect(parsed.firmwareVersion).toBe("10.00.05.06");
    expect(parsed.colorMode).toBe("dlog_m");
    expect(parsed.hasImuTelemetry).toBe(true);
    expect(parsed.imuSampleCount).toBe(1);
    expect(parsed.lenses).toHaveLength(2);
    expect(parsed.lenses![0].fx).toBeCloseTo(1039.39, 1);
    expect(parsed.lenses![0].k5).toBeCloseTo(0.00108, 4);
    expect(parsed.lenses![0].p1).toBeCloseTo(0.00022, 4);
    expect(parsed.lenses![0].yawDegrees).toBeCloseTo(-179.12, 2);
    expect(parsed.lenses![1].yawDegrees).toBeCloseTo(-0.07, 2);
    expect(parsed.lenses![1].extrinsicQuaternion).toBeTruthy();
  });

  it("parses Osmo 360 II / Avata 360 dewarp field 5 layout", () => {
    const camdBox = buildSyntheticDjiCamdBox({
      model: "Osmo 360 II",
      schemaFile: "dvtm_eagle4_wa530.proto",
      colorMode: 0,
      dewarpContainerField: 5,
    });
    const parsed = parseDjiCamdBuffer(camdBox.subarray(8));
    expect(parsed.cameraModel).toBe("Osmo 360 II");
    expect(parsed.colorMode).toBe("default");
    expect(parsed.lenses).toHaveLength(2);
  });

  it("detects .OSV container, companion .LRF proxy, and DJI flat camera D-Log M on disk", async () => {
    const dir = await mkdtemp(join(tmpdir(), "editkin-osv-parse-"));
    try {
      const osvPath = join(dir, "DJI_20261230_0001_D.OSV");
      const lrfPath = join(dir, "DJI_20261230_0001_D.LRF");
      const actionPath = join(dir, "DJI_ACTION6_0001.MP4");
      const osvFile = Buffer.concat([
        mp4Box("ftyp", Buffer.from("isom\0\0\0\0isom", "latin1")),
        mp4Box("mdat", Buffer.alloc(16)),
        buildSyntheticDjiCamdBox(),
      ]);
      await writeFile(osvPath, osvFile);
      await writeFile(lrfPath, osvFile);

      // DJI Osmo Action 6 / Osmo Nano flat clip with D-Log M in camd (single stream, no dual fisheye)
      const flatClipHeader = Buffer.concat([pbString(10, "Osmo Action 6")]);
      const flatCamd = mp4Box("camd", Buffer.concat([
        mp4Box("ftyp", Buffer.from("isom\0\0\0\0isom", "latin1")),
        mp4Box("mdat", Buffer.concat([
          pbBytes(1, pbBytes(1, flatClipHeader)),
          pbBytes(2, pbBytes(2, pbBytes(4, pbVarint(1, 19)))),
        ])),
      ]));
      await writeFile(actionPath, Buffer.concat([
        mp4Box("ftyp", Buffer.from("isom\0\0\0\0isom", "latin1")),
        flatCamd,
      ]));

      const osvInfo = await inspectDjiOrSphericalContainer(osvPath, 2);
      expect(osvInfo.spherical?.projection).toBe("dji_osv_dual_fisheye");
      expect(osvInfo.spherical?.detectedBy).toBe("dji_osv_camd");
      expect(osvInfo.spherical?.companionLrfUri).toBe(lrfPath);
      expect(osvInfo.djiColorMode).toBe("dlog_m");

      const actionInfo = await inspectDjiOrSphericalContainer(actionPath, 1);
      expect(actionInfo.spherical).toBeUndefined();
      expect(actionInfo.cameraModel).toBe("Osmo Action 6");
      expect(actionInfo.djiColorMode).toBe("dlog_m");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
