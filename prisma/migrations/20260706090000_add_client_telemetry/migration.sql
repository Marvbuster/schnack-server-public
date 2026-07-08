-- AlterTable
ALTER TABLE "User" ADD COLUMN     "lastApiVersion" TEXT,
ADD COLUMN     "lastAppBuild" TEXT,
ADD COLUMN     "lastAppVersion" TEXT,
ADD COLUMN     "lastPlatform" TEXT,
ADD COLUMN     "lastUserAgent" TEXT;
