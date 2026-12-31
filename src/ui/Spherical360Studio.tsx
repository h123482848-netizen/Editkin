import {
  DEFAULT_SPHERICAL_360,
  evaluateSpherical360Pose,
  SPHERICAL_360_MAX_FOV,
  SPHERICAL_360_MAX_KEYFRAMES,
  SPHERICAL_360_MIN_FOV,
  SPHERICAL_360_PRESETS,
  spherical360FromPreset,
  type KeyframeEasing,
  type MediaAsset,
  type Spherical360Settings,
  type SphericalOutputProjection,
  type TimelineClip,
} from "../domain/types";

export interface Spherical360StudioProps {
  asset: MediaAsset;
  clip: TimelineClip;
  playhead: number;
  projectFps: number;
  disabledReason?: string;
  onChange: (settings?: Spherical360Settings) => void;
}

const PROJECTION_OPTIONS: ReadonlyArray<readonly [SphericalOutputProjection, string]> = [
  ["rectilinear", "平面透視（16:9 / 9:16 正常畫面）"],
  ["stereographic", "小行星 / 球面（Tiny Planet）"],
  ["fisheye", "魚眼廣角（Action FPV）"],
  ["pannini", "Pannini 建築廣角（減少邊緣變形）"],
  ["equirectangular", "保留 360° 全景（2:1 輸出供 YouTube / VR）"],
];

function projectionBadge(asset: MediaAsset): string {
  const spherical = asset.spherical;
  if (!spherical) return "手動 360° 模式";
  if (spherical.projection === "dji_osv_dual_fisheye") {
    return `${spherical.cameraModel ?? "DJI Osmo 360"} · .OSV 雙魚眼${spherical.lenses ? "（已讀取鏡頭校準）" : ""}`;
  }
  if (spherical.projection === "dual_fisheye_sbs") {
    return `${spherical.cameraModel ?? "DJI 360 Proxy"} · .LRF 雙魚眼`;
  }
  return `${spherical.cameraModel ? `${spherical.cameraModel} · ` : ""}360° 等距柱狀 MP4`;
}

export default function Spherical360Studio({
  asset,
  clip,
  playhead,
  projectFps,
  disabledReason,
  onChange,
}: Spherical360StudioProps) {
  const settings = clip.spherical360;
  const active = Boolean(settings?.enabled);
  const localTime = Math.max(0, Math.min(clip.duration, playhead - clip.timelineStart));
  const pose = settings ? evaluateSpherical360Pose(settings, localTime, projectFps) : evaluateSpherical360Pose(DEFAULT_SPHERICAL_360, 0, projectFps);
  const isOsv = asset.spherical?.projection === "dji_osv_dual_fisheye" || asset.spherical?.projection === "dual_fisheye_sbs";
  const hasDlogM = asset.spherical?.colorMode === "dlog_m" || asset.color?.interpretation === "dji_dlog";

  const patchPose = (patch: Partial<{ yawDegrees: number; pitchDegrees: number; rollDegrees: number; fovDegrees: number }>) => {
    const current = settings ?? structuredClone(DEFAULT_SPHERICAL_360);
    const existingKfIndex = current.keyframes.findIndex((kf) => Math.abs(kf.time - localTime) < 0.5 / Math.max(1, projectFps));
    if (existingKfIndex >= 0) {
      const keyframes = current.keyframes.map((kf, idx) => (idx === existingKfIndex ? { ...kf, ...patch } : kf));
      onChange({ ...current, enabled: true, keyframes });
      return;
    }
    onChange({ ...current, enabled: true, ...patch });
  };

  const recordKeyframe = () => {
    const current = settings ?? structuredClone(DEFAULT_SPHERICAL_360);
    const alignedTime = Math.round(localTime * projectFps) / projectFps;
    const keyframe = {
      id: `s360-kf-${Math.round(alignedTime * 1000)}`,
      time: alignedTime,
      yawDegrees: Number(pose.yawDegrees.toFixed(1)),
      pitchDegrees: Number(pose.pitchDegrees.toFixed(1)),
      rollDegrees: Number(pose.rollDegrees.toFixed(1)),
      fovDegrees: Number(pose.fovDegrees.toFixed(1)),
      easing: "ease_in_out" as const,
    };
    const existing = current.keyframes.findIndex((candidate) => Math.abs(candidate.time - alignedTime) < 0.0005);
    const keyframes = existing >= 0
      ? current.keyframes.map((candidate, index) => (index === existing ? { ...keyframe, id: candidate.id } : candidate))
      : [...current.keyframes, keyframe].sort((left, right) => left.time - right.time);
    onChange({ ...current, enabled: true, keyframes });
  };

  return (
    <details
      className="inspector-section scene-25d-controls"
      data-testid="spherical-360-controls"
      open={active || Boolean(asset.spherical)}
    >
      <summary>
        360° 全景取景{" "}
        <small>
          {active
            ? `${settings!.outputProjection === "equirectangular" ? "360° 輸出" : "已啟用重新構圖"} · ${settings!.keyframes.length} 關鍵幀`
            : asset.spherical
              ? "偵測到 DJI / 360° 全景素材"
              : "支援 DJI Osmo 360 (.OSV) 與 2:1 全景 MP4"}
        </small>
      </summary>
      <div className="tool-surface-heading">
        <strong>{projectionBadge(asset)}</strong>
        <span>
          {hasDlogM ? "D-Log M" : "標準色彩"}
          {asset.spherical?.hasImuTelemetry ? " · 含 IMU 姿態" : ""}
        </span>
      </div>
      {!active ? (
        <>
          <p className="scene-25d-note">
            支援 DJI Osmo 360 原生 <code>.OSV</code>（自動雙魚眼拼接、鏡頭校準、水平鎖定）與 DJI Studio / Mimo 匯出的 2:1 全景 MP4。啟用後可直接拖曳預覽畫面轉向並加上運鏡關鍵幀。
          </p>
          <button
            type="button"
            className="primary-tool-action"
            disabled={Boolean(disabledReason)}
            title={disabledReason}
            onClick={() => onChange({
              ...structuredClone(DEFAULT_SPHERICAL_360),
              yawDegrees: asset.spherical?.initialYawDegrees ?? 0,
              pitchDegrees: asset.spherical?.initialPitchDegrees ?? 0,
              rollDegrees: asset.spherical?.initialRollDegrees ?? 0,
            })}
            data-testid="enable-spherical-360"
          >
            啟用 360° 全景取景
          </button>
          {disabledReason && <small>{disabledReason}</small>}
        </>
      ) : (
        <>
          <div className="motion-quick-grid" data-testid="spherical-360-presets">
            {SPHERICAL_360_PRESETS.map((preset) => (
              <button
                type="button"
                key={preset.id}
                className="motion-preset-card card"
                title={preset.summary}
                data-testid={`spherical-preset-${preset.id}`}
                onClick={() => onChange(spherical360FromPreset(preset.id, settings))}
              >
                <span>
                  <b>{preset.name}</b>
                  <i>{preset.settings.fovDegrees}°</i>
                </span>
                <small>套用</small>
              </button>
            ))}
          </div>

          <label className="field-label">
            輸出投影模式
            <select
              value={settings!.outputProjection}
              data-testid="spherical-360-projection"
              onChange={(event) => onChange({ ...settings!, outputProjection: event.target.value as SphericalOutputProjection })}
            >
              {PROJECTION_OPTIONS.map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>

          <div className="transform-grid">
            <label>
              左右轉向 (Yaw)
              <input
                type="range"
                min="-360"
                max="360"
                step="0.5"
                value={pose.yawDegrees}
                data-testid="spherical-360-yaw"
                onChange={(event) => patchPose({ yawDegrees: Number(event.target.value) })}
              />
              <output>{pose.yawDegrees.toFixed(1)}°</output>
            </label>
            <label>
              上下俯仰 (Pitch)
              <input
                type="range"
                min="-90"
                max="90"
                step="0.5"
                value={pose.pitchDegrees}
                data-testid="spherical-360-pitch"
                onChange={(event) => patchPose({ pitchDegrees: Number(event.target.value) })}
              />
              <output>{pose.pitchDegrees.toFixed(1)}°</output>
            </label>
            <label>
              水平翻滾 (Roll)
              <input
                type="range"
                min="-180"
                max="180"
                step="0.5"
                value={pose.rollDegrees}
                data-testid="spherical-360-roll"
                onChange={(event) => patchPose({ rollDegrees: Number(event.target.value) })}
              />
              <output>{pose.rollDegrees.toFixed(1)}°</output>
            </label>
            <label>
              視角縮放 (FOV)
              <input
                type="range"
                min={SPHERICAL_360_MIN_FOV}
                max={SPHERICAL_360_MAX_FOV}
                step="1"
                value={pose.fovDegrees}
                disabled={settings!.outputProjection === "equirectangular"}
                data-testid="spherical-360-fov"
                onChange={(event) => patchPose({ fovDegrees: Number(event.target.value) })}
              />
              <output>{pose.fovDegrees.toFixed(0)}°</output>
            </label>
          </div>

          <div className="transform-grid">
            <label className="inspector-toggle-row">
              <span>陀螺儀水平鎖定</span>
              <input
                type="checkbox"
                checked={settings!.horizonLock}
                data-testid="spherical-360-horizon-lock"
                onChange={(event) => onChange({ ...settings!, horizonLock: event.target.checked })}
              />
            </label>
            {isOsv && (
              <label>
                雙魚眼接縫羽化
                <input
                  type="range"
                  min="0"
                  max="20"
                  step="1"
                  value={settings!.stitchSeamBlendDegrees ?? 6}
                  data-testid="spherical-360-seam-blend"
                  onChange={(event) => onChange({ ...settings!, stitchSeamBlendDegrees: Number(event.target.value) })}
                />
                <output>{settings!.stitchSeamBlendDegrees ?? 6}°</output>
              </label>
            )}
          </div>

          <div className="lens-keyframe-controls" data-testid="spherical-360-keyframes">
            <button
              type="button"
              className="mini-action"
              disabled={settings!.keyframes.length >= SPHERICAL_360_MAX_KEYFRAMES}
              onClick={recordKeyframe}
              data-testid="add-spherical-360-keyframe"
            >
              ◆ 在 {localTime.toFixed(2)}s 記錄 360° 運鏡
            </button>
            {settings!.keyframes.map((keyframe) => (
              <div className="lens-keyframe-row" key={keyframe.id}>
                <span>
                  {keyframe.time.toFixed(2)}s · Y {keyframe.yawDegrees.toFixed(0)}° · P {keyframe.pitchDegrees.toFixed(0)}° · {keyframe.fovDegrees.toFixed(0)}°
                </span>
                <select
                  aria-label={`${keyframe.time.toFixed(2)} 秒 360° 運鏡緩動`}
                  value={keyframe.easing}
                  onChange={(event) => onChange({
                    ...settings!,
                    keyframes: settings!.keyframes.map((candidate) => (
                      candidate.id === keyframe.id
                        ? { ...candidate, easing: event.target.value as KeyframeEasing }
                        : candidate
                    )),
                  })}
                >
                  <option value="linear">線性</option>
                  <option value="hold">停格</option>
                  <option value="ease_in">慢進</option>
                  <option value="ease_out">慢出</option>
                  <option value="ease_in_out">平滑</option>
                  <option value="spring_soft">柔和彈性</option>
                </select>
                <button
                  type="button"
                  aria-label={`刪除 ${keyframe.time.toFixed(2)} 秒 360° 關鍵幀`}
                  onClick={() => onChange({
                    ...settings!,
                    keyframes: settings!.keyframes.filter((candidate) => candidate.id !== keyframe.id),
                  })}
                >
                  ×
                </button>
              </div>
            ))}
          </div>

          <p className="scene-25d-note">
            提示：可直接於中央預覽畫面拖曳旋轉視角、滾輪縮放 FOV。匯出時會直接從原始全景解析度以 Lanczos 重新取樣；若選擇「保留 360° 全景」會自動寫入標準球面中繼資料。
          </p>
          <div className="caption-background-presets">
            <button
              type="button"
              className="mini-action"
              onClick={() => patchPose({ yawDegrees: 0, pitchDegrees: 0, rollDegrees: 0, fovDegrees: 95 })}
            >
              重設視角
            </button>
            <button
              type="button"
              className="mini-action"
              data-testid="disable-spherical-360"
              onClick={() => onChange(undefined)}
            >
              關閉 360° 取景
            </button>
          </div>
        </>
      )}
    </details>
  );
}
