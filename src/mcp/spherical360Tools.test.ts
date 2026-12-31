import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createDemoProject } from "../domain/demo";
import { writeProjectFileAtomic } from "../application/projectFiles";
import { buildClip360ReframeCommand } from "../application/spherical360Service";
import { createServerForEnvironment } from "./server";
import { readProject } from "./storage";

describe("spherical360 MCP tools", () => {
  it("registers DJI 360 tools on standard MCP server and keeps remote-only closed", () => {
    const server = createServerForEnvironment({ EDITKIN_WORKSPACE: process.cwd() });
    const tools = (server as unknown as { _registeredTools?: Record<string, unknown> })._registeredTools ?? {};
    expect(tools).toHaveProperty("inspect_dji_360_media");
    expect(tools).toHaveProperty("stitch_dji_osv_media");
    expect(tools).toHaveProperty("configure_clip_360_reframe");

    const remoteOnly = createServerForEnvironment({ EDITKIN_MCP_MODE: "remote-only" });
    const remoteTools = (remoteOnly as unknown as { _registeredTools?: Record<string, unknown> })._registeredTools ?? {};
    expect(remoteTools).not.toHaveProperty("inspect_dji_360_media");
    expect(remoteTools).not.toHaveProperty("stitch_dji_osv_media");
    expect(remoteTools).not.toHaveProperty("configure_clip_360_reframe");
  });

  it("configures clip 360 reframing via buildClip360ReframeCommand and MCP handler", async () => {
    const dir = await mkdtemp(join(tmpdir(), "editkin-mcp-360-"));
    const prevWorkspace = process.env.EDITKIN_WORKSPACE;
    process.env.EDITKIN_WORKSPACE = dir;
    try {
      const projectPath = join(dir, "dji-test.editkin.json");
      const project = createDemoProject();
      const clip = project.tracks[0]!.clips[0]!;
      await writeProjectFileAtomic(projectPath, project, project.revision);

      const cmd = buildClip360ReframeCommand({
        clipId: clip.id,
        presetId: "tiny_planet",
        yawDegrees: 90,
        horizonLock: true,
      });
      expect(cmd.type).toBe("set_clip_spherical_360");

      const server = createServerForEnvironment({ EDITKIN_WORKSPACE: dir });
      const registered = (server as unknown as {
        _registeredTools: Record<string, { handler: (args: Record<string, unknown>) => Promise<{ isError?: boolean; content: Array<{ text: string }> }> }>;
      })._registeredTools;
      const result = await registered.configure_clip_360_reframe!.handler({
        projectPath: "dji-test.editkin.json",
        clipId: clip.id,
        presetId: "action_wide",
        yawDegrees: 120,
        pitchDegrees: -10,
        keyframes: [
          { id: "kf-a", time: 1.0, yawDegrees: 180, pitchDegrees: 0, rollDegrees: 0, fovDegrees: 100, easing: "ease_in_out" },
        ],
      });
      expect(result.isError).not.toBe(true);
      const saved = await readProject("dji-test.editkin.json");
      expect(saved.tracks[0]!.clips[0]!.spherical360?.yawDegrees).toBe(120);
      expect(saved.tracks[0]!.clips[0]!.spherical360?.fovDegrees).toBe(118);
      expect(saved.tracks[0]!.clips[0]!.spherical360?.keyframes).toHaveLength(1);
    } finally {
      if (prevWorkspace === undefined) delete process.env.EDITKIN_WORKSPACE;
      else process.env.EDITKIN_WORKSPACE = prevWorkspace;
      await rm(dir, { recursive: true, force: true });
    }
  });
});
