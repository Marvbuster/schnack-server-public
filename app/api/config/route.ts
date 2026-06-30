import { NextResponse } from 'next/server';
import { API_VERSION, MIN_CLIENT_VERSION } from '@/lib/version';

const IMAGE_TTL_DAYS = parseInt(process.env.IMAGE_TTL_DAYS || '30');
const VIDEO_TTL_DAYS = parseInt(process.env.VIDEO_TTL_DAYS || '14');
const MAX_VIDEO_DURATION = parseInt(process.env.MAX_VIDEO_DURATION || '180');
const MAX_FILE_SIZE = parseInt(process.env.MAX_FILE_SIZE || '52428800');
const MAX_VIDEO_SIZE = parseInt(process.env.MAX_VIDEO_SIZE || '104857600');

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
    },
  });
}
