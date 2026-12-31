import type { AssetKind, MediaAsset } from "../domain/types";
import { makeId } from "./format";

export interface ImportedBrowserMedia {
  asset: MediaAsset;
  runtimeUrl: string;
}

function kindFromFile(file: File): AssetKind {
  if (file.type.startsWith("video/") || /\.(osv|lrf|mp4|mov|m4v|mkv|webm)$/i.test(file.name)) return "video";
  if (file.type.startsWith("audio/")) return "audio";
  if (file.type.startsWith("image/")) return "image";
  throw new Error(`不支援的檔案格式：${file.name}`);
}

function mediaMetadata(url: string, kind: "video" | "audio"): Promise<{
  duration: number;
  width?: number;
  height?: number;
}> {
  return new Promise((resolve, reject) => {
    const media = document.createElement(kind);
    media.preload = "metadata";
    media.onloadedmetadata = () => {
      const video = media as HTMLVideoElement;
      resolve({
        duration: media.duration,
        width: kind === "video" ? video.videoWidth : undefined,
        height: kind === "video" ? video.videoHeight : undefined,
      });
    };
    media.onerror = () => reject(new Error("瀏覽器無法讀取這個媒體檔案"));
    media.src = url;
  });
}

function imageMetadata(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
    image.onerror = () => reject(new Error("瀏覽器無法讀取這張圖片"));
    image.src = url;
  });
}

function inferBrowserSphericalMetadata(file: File, width?: number, height?: number): MediaAsset["spherical"] {
  if (/\.osv$/i.test(file.name)) {
    return {
      schema: "editkin.spherical-media/v1",
      projection: "dji_osv_dual_fisheye",
      stereoMode: "mono",
      cameraModel: "DJI Osmo 360",
      detectedBy: "dji_osv_dual_stream",
      rearStreamIndex: 0,
      frontStreamIndex: 1,
    };
  }
  if (/\.lrf$/i.test(file.name) && width && height && Math.abs(width / height - 2) < 0.05) {
    return {
      schema: "editkin.spherical-media/v1",
      projection: "dual_fisheye_sbs",
      stereoMode: "mono",
      cameraModel: "DJI Osmo 360 Proxy",
      detectedBy: "dji_osv_dual_stream",
    };
  }
  if (width && height && Math.abs(width / height - 2) < 0.03 && /(360|pano|osmo.?360|equirect)/i.test(file.name)) {
    return {
      schema: "editkin.spherical-media/v1",
      projection: "equirectangular",
      stereoMode: "mono",
      detectedBy: "spherical_metadata",
    };
  }
  return undefined;
}

export async function importBrowserMedia(file: File): Promise<ImportedBrowserMedia> {
  const kind = kindFromFile(file);
  const runtimeUrl = URL.createObjectURL(file);
  try {
    const metadata = kind === "image"
      ? { ...(await imageMetadata(runtimeUrl)), duration: 5 }
      : await mediaMetadata(runtimeUrl, kind);
    if (!Number.isFinite(metadata.duration) || metadata.duration <= 0) {
      throw new Error(`讀不到 ${file.name} 的有效時長`);
    }
    const spherical = inferBrowserSphericalMetadata(file, metadata.width, metadata.height);
    return {
      runtimeUrl,
      asset: {
        id: makeId("asset"),
        name: file.name,
        kind,
        uri: `local://${encodeURIComponent(file.name)}`,
        duration: metadata.duration,
        width: metadata.width,
        height: metadata.height,
        ...(spherical ? { spherical } : {}),
      },
    };
  } catch (error) {
    URL.revokeObjectURL(runtimeUrl);
    throw error;
  }
}
