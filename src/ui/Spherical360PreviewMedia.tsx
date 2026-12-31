import { useEffect, useRef, useState, type CSSProperties } from "react";
import {
  evaluateSpherical360Pose,
  SPHERICAL_360_MAX_FOV,
  SPHERICAL_360_MIN_FOV,
  type MediaAsset,
  type Spherical360Settings,
  type SphericalOutputProjection,
} from "../domain/types";

const VERTEX_SHADER = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform float u_aspect;
uniform float u_yaw;
uniform float u_pitch;
uniform float u_roll;
uniform float u_hfov;
uniform int u_proj;
in vec2 v_uv;
out vec4 fragColor;

const float PI = 3.14159265358979323846;

mat3 rotY(float a) {
  float c = cos(a), s = sin(a);
  return mat3(c, 0.0, s, 0.0, 1.0, 0.0, -s, 0.0, c);
}
mat3 rotX(float a) {
  float c = cos(a), s = sin(a);
  return mat3(1.0, 0.0, 0.0, 0.0, c, -s, 0.0, s, c);
}
mat3 rotZ(float a) {
  float c = cos(a), s = sin(a);
  return mat3(c, -s, 0.0, s, c, 0.0, 0.0, 0.0, 1.0);
}

void main() {
  vec2 ndc = vec2(v_uv.x * 2.0 - 1.0, (1.0 - v_uv.y) * 2.0 - 1.0);
  vec3 dir;

  if (u_proj == 4) {
    // Equirectangular re-orientation
    float lon = ndc.x * PI;
    float lat = -ndc.y * (PI * 0.5);
    dir = vec3(cos(lat) * sin(lon), sin(lat), cos(lat) * cos(lon));
  } else if (u_proj == 1) {
    // Stereographic (Tiny Planet / Crystal Ball)
    float scale = tan(u_hfov * 0.25);
    float x = ndc.x * scale;
    float y = -ndc.y * scale / max(0.01, u_aspect);
    float r2 = x * x + y * y;
    dir = normalize(vec3(2.0 * x, 2.0 * y, 1.0 - r2));
  } else if (u_proj == 2) {
    // Equidistant Fisheye
    float sx = ndc.x * (u_hfov * 0.5);
    float sy = -ndc.y * (u_hfov * 0.5) / max(0.01, u_aspect);
    float theta = length(vec2(sx, sy));
    if (theta > PI) {
      fragColor = vec4(0.0, 0.0, 0.0, 1.0);
      return;
    }
    float phi = atan(sy, sx);
    dir = vec3(sin(theta) * cos(phi), sin(theta) * sin(phi), cos(theta));
  } else if (u_proj == 3) {
    // Pannini projection (d = 1)
    float halfFov = clamp(u_hfov * 0.5, 0.1, 1.48);
    float sx = ndc.x * tan(halfFov * 0.5) * 2.0;
    float sy = -ndc.y * tan(halfFov * 0.5) * 2.0 / max(0.01, u_aspect);
    float lon = 2.0 * atan(sx * 0.5);
    float lat = atan(sy * cos(lon * 0.5) * cos(lon * 0.5));
    dir = vec3(cos(lat) * sin(lon), sin(lat), cos(lat) * cos(lon));
  } else {
    // Rectilinear (flat perspective)
    float tanHalfX = tan(clamp(u_hfov * 0.5, 0.1, 1.48));
    float tanHalfY = tanHalfX / max(0.01, u_aspect);
    dir = normalize(vec3(ndc.x * tanHalfX, -ndc.y * tanHalfY, 1.0));
  }

  // Apply camera yaw / pitch / roll (matches FFmpeg v360 rorder=ypr)
  vec3 world = rotY(u_yaw) * rotX(u_pitch) * rotZ(u_roll) * dir;
  float lon = atan(world.x, world.z);
  float lat = asin(clamp(world.y, -1.0, 1.0));
  vec2 eqUv = vec2(fract(lon / (2.0 * PI) + 0.5), clamp(0.5 - lat / PI, 0.0, 1.0));
  fragColor = texture(u_tex, eqUv);
}`;

const PROJECTION_INDEX: Record<SphericalOutputProjection, number> = {
  rectilinear: 0,
  stereographic: 1,
  fisheye: 2,
  pannini: 3,
  equirectangular: 4,
};

export interface Spherical360PreviewMediaProps {
  asset: MediaAsset;
  source: string;
  settings: Spherical360Settings;
  localTime: number;
  projectFps: number;
  projectWidth: number;
  projectHeight: number;
  className?: string;
  style?: CSSProperties;
  muted?: boolean;
  playing?: boolean;
  videoRef?: (node: HTMLVideoElement | null) => void;
  imageRef?: (node: HTMLImageElement | null) => void;
  onMediaError?: (error?: MediaError | null) => void;
  onMediaLoaded?: (video?: HTMLVideoElement) => void;
  onInteractiveLook?: (patch: { yawDegrees?: number; pitchDegrees?: number; fovDegrees?: number }) => void;
  testId?: string;
}

export default function Spherical360PreviewMedia({
  asset,
  source,
  settings,
  localTime,
  projectFps,
  projectWidth,
  projectHeight,
  className,
  style,
  muted = false,
  playing = false,
  videoRef,
  imageRef,
  onMediaError,
  onMediaLoaded,
  onInteractiveLook,
  testId,
}: Spherical360PreviewMediaProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const localImageRef = useRef<HTMLImageElement | null>(null);
  const glStateRef = useRef<{
    gl: WebGL2RenderingContext;
    program: WebGLProgram;
    texture: WebGLTexture;
    locs: {
      aspect: WebGLUniformLocation | null;
      yaw: WebGLUniformLocation | null;
      pitch: WebGLUniformLocation | null;
      roll: WebGLUniformLocation | null;
      hfov: WebGLUniformLocation | null;
      proj: WebGLUniformLocation | null;
    };
  } | null>(null);
  const [webglUnsupported, setWebglUnsupported] = useState(false);
  const dragRef = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);
  const pose = evaluateSpherical360Pose(settings, localTime, projectFps);
  const poseRef = useRef(pose);
  poseRef.current = pose;
  const projectionRef = useRef(settings.outputProjection);
  projectionRef.current = settings.outputProjection;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof WebGL2RenderingContext === "undefined") {
      setWebglUnsupported(true);
      return;
    }
    const gl = canvas.getContext("webgl2", { premultipliedAlpha: false, antialias: true });
    if (!gl) {
      setWebglUnsupported(true);
      return;
    }
    const compile = (type: number, src: string) => {
      const shader = gl.createShader(type);
      if (!shader) return null;
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        gl.deleteShader(shader);
        return null;
      }
      return shader;
    };
    const vs = compile(gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    if (!vs || !fs) {
      setWebglUnsupported(true);
      return;
    }
    const program = gl.createProgram()!;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      setWebglUnsupported(true);
      return;
    }
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    const posLoc = gl.getAttribLocation(program, "a_pos");
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    glStateRef.current = {
      gl,
      program,
      texture,
      locs: {
        aspect: gl.getUniformLocation(program, "u_aspect"),
        yaw: gl.getUniformLocation(program, "u_yaw"),
        pitch: gl.getUniformLocation(program, "u_pitch"),
        roll: gl.getUniformLocation(program, "u_roll"),
        hfov: gl.getUniformLocation(program, "u_hfov"),
        proj: gl.getUniformLocation(program, "u_proj"),
      },
    };
    return () => {
      gl.deleteTexture(texture);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      glStateRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (webglUnsupported) return;
    let rafId = 0;
    let disposed = false;
    const renderFrame = () => {
      if (disposed) return;
      const state = glStateRef.current;
      const canvas = canvasRef.current;
      const media = asset.kind === "image" ? localImageRef.current : localVideoRef.current;
      if (state && canvas && media) {
        const ready = asset.kind === "image"
          ? (media as HTMLImageElement).complete && (media as HTMLImageElement).naturalWidth > 0
          : (media as HTMLVideoElement).readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && (media as HTMLVideoElement).videoWidth > 0;
        if (ready) {
          const targetW = Math.max(2, Math.min(1280, Math.round(canvas.clientWidth || projectWidth)));
          const targetH = Math.max(2, Math.min(1280, Math.round(canvas.clientHeight || projectHeight)));
          if (canvas.width !== targetW || canvas.height !== targetH) {
            canvas.width = targetW;
            canvas.height = targetH;
          }
          const { gl, program, texture, locs } = state;
          gl.viewport(0, 0, canvas.width, canvas.height);
          gl.useProgram(program);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, texture);
          try {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, media);
          } catch {
            // Tainted or transient decode frame; skip until next frame.
          }
          const current = poseRef.current;
          gl.uniform1f(locs.aspect, projectWidth / Math.max(1, projectHeight));
          gl.uniform1f(locs.yaw, (current.yawDegrees * Math.PI) / 180);
          gl.uniform1f(locs.pitch, (current.pitchDegrees * Math.PI) / 180);
          gl.uniform1f(locs.roll, (current.rollDegrees * Math.PI) / 180);
          gl.uniform1f(locs.hfov, (current.fovDegrees * Math.PI) / 180);
          gl.uniform1i(locs.proj, PROJECTION_INDEX[projectionRef.current]);
          gl.drawArrays(gl.TRIANGLES, 0, 6);
        }
      }
      if (playing) rafId = requestAnimationFrame(renderFrame);
    };
    rafId = requestAnimationFrame(renderFrame);
    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
    };
  }, [asset.kind, localTime, playing, pose.fovDegrees, pose.pitchDegrees, pose.rollDegrees, pose.yawDegrees, projectHeight, projectWidth, settings.outputProjection, source, webglUnsupported]);

  const hiddenMediaStyle: CSSProperties = webglUnsupported
    ? { width: "100%", height: "100%", objectFit: "cover" }
    : { position: "absolute", width: 1, height: 1, opacity: 0, pointerEvents: "none" };

  return (
    <div
      className={className}
      style={{ ...style, cursor: onInteractiveLook ? "grab" : undefined, touchAction: "none" }}
      data-testid="preview-spherical-360"
      data-spherical-projection={settings.outputProjection}
      data-spherical-yaw={pose.yawDegrees.toFixed(1)}
      data-spherical-pitch={pose.pitchDegrees.toFixed(1)}
      data-spherical-fov={pose.fovDegrees.toFixed(1)}
      onPointerDown={onInteractiveLook ? (event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        dragRef.current = { x: event.clientX, y: event.clientY, yaw: pose.yawDegrees, pitch: pose.pitchDegrees };
      } : undefined}
      onPointerMove={onInteractiveLook ? (event) => {
        const drag = dragRef.current;
        if (!drag) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        const dx = (event.clientX - drag.x) / Math.max(1, bounds.width);
        const dy = (event.clientY - drag.y) / Math.max(1, bounds.height);
        const nextYaw = Math.max(-360, Math.min(360, Number((drag.yaw - dx * pose.fovDegrees).toFixed(1))));
        const nextPitch = Math.max(-90, Math.min(90, Number((drag.pitch + dy * (pose.fovDegrees * 0.65)).toFixed(1))));
        onInteractiveLook({ yawDegrees: nextYaw, pitchDegrees: nextPitch });
      } : undefined}
      onPointerUp={onInteractiveLook ? () => { dragRef.current = null; } : undefined}
      onWheel={onInteractiveLook ? (event) => {
        event.preventDefault();
        const nextFov = Math.max(
          SPHERICAL_360_MIN_FOV,
          Math.min(SPHERICAL_360_MAX_FOV, Number((pose.fovDegrees + Math.sign(event.deltaY) * 4).toFixed(1))),
        );
        onInteractiveLook({ fovDegrees: nextFov });
      } : undefined}
    >
      {!webglUnsupported && (
        <canvas
          ref={canvasRef}
          style={{ display: "block", width: "100%", height: "100%" }}
          aria-label={`360° 全景互動預覽 · ${asset.name}`}
        />
      )}
      {asset.kind === "image" ? (
        <img
          ref={(node) => {
            localImageRef.current = node;
            imageRef?.(node);
          }}
          src={source}
          alt={asset.name}
          crossOrigin="anonymous"
          style={hiddenMediaStyle}
          data-testid={testId ?? "preview-image"}
          onError={() => onMediaError?.()}
          onLoad={() => onMediaLoaded?.()}
        />
      ) : (
        <video
          ref={(node) => {
            localVideoRef.current = node;
            videoRef?.(node);
          }}
          src={source}
          playsInline
          muted={muted}
          preload="auto"
          crossOrigin="anonymous"
          style={hiddenMediaStyle}
          data-testid={testId ?? "preview-video"}
          onError={(event) => onMediaError?.(event.currentTarget.error)}
          onLoadedData={(event) => onMediaLoaded?.(event.currentTarget)}
        />
      )}
    </div>
  );
}
