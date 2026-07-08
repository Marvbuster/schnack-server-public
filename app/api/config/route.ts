import { NextResponse } from 'next/server';
import { API_VERSION, MIN_CLIENT_VERSION } from '@/lib/version';

const IMAGE_TTL_DAYS = parseInt(process.env.IMAGE_TTL_DAYS || '30');
const VIDEO_TTL_DAYS = parseInt(process.env.VIDEO_TTL_DAYS || '14');
const MAX_VIDEO_DURATION = parseInt(process.env.MAX_VIDEO_DURATION || '180');
const MAX_FILE_SIZE = parseInt(process.env.MAX_FILE_SIZE || '52428800');
const MAX_VIDEO_SIZE = parseInt(process.env.MAX_VIDEO_SIZE || '104857600');

// Android In-App-Update (Sideload). Env-getrieben, damit Prod-URL/Build NICHT im
// Source (OSS-Sync) landen. Block erscheint nur, wenn versionCode + apkUrl gesetzt sind;
// Self-Hoster ohne diese Envs bekommen kein Update-Angebot. iOS entfällt (App Store).
const ANDROID_LATEST_VERSION_CODE = parseInt(process.env.ANDROID_LATEST_VERSION_CODE || '0');
const ANDROID_LATEST_VERSION_NAME = process.env.ANDROID_LATEST_VERSION_NAME || '';
const ANDROID_APK_URL = process.env.ANDROID_APK_URL || '';
const ANDROID_APK_SHA256 = process.env.ANDROID_APK_SHA256 || '';

function androidRelease() {
  if (!ANDROID_LATEST_VERSION_CODE || !ANDROID_APK_URL) return undefined;
  return {
    latestVersionCode: ANDROID_LATEST_VERSION_CODE,
    latestVersionName: ANDROID_LATEST_VERSION_NAME,
    apkUrl: ANDROID_APK_URL,
    apkSha256: ANDROID_APK_SHA256 || null,
  };
}

export async function GET() {
  return NextResponse.json({
    data: {
      apiVersion: API_VERSION,
      minClientVersion: MIN_CLIENT_VERSION,
      imageTTLDays: IMAGE_TTL_DAYS,
      videoTTLDays: VIDEO_TTL_DAYS,
      maxVideoDuration: MAX_VIDEO_DURATION,
      maxFileSize: MAX_FILE_SIZE,
      maxVideoSize: MAX_VIDEO_SIZE,
      android: androidRelease(),
    },
  });
}
