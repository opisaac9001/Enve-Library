import { IsBase64, IsIn, IsString, MaxLength } from 'class-validator';

import { VISION_SCAN_KINDS, VISION_SCAN_MAX_IMAGE_BASE64_LENGTH, type VisionScanKind, type VisionScanRequest } from '@bookorbit/types';

export const VISION_SCAN_BODY_LIMIT_BYTES = VISION_SCAN_MAX_IMAGE_BASE64_LENGTH + 64 * 1024;

export class VisionScanDto implements VisionScanRequest {
  @IsIn(VISION_SCAN_KINDS)
  kind!: VisionScanKind;

  @IsString()
  @MaxLength(VISION_SCAN_MAX_IMAGE_BASE64_LENGTH)
  @IsBase64()
  image!: string;
}
