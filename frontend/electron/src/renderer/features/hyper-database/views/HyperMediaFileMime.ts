import { MediaFileTypePB } from '@shared/protobuf/hyper-database2/media_entities_pb';

/**
 * A MIME hint for a database attachment's stored type, so HyperFileTypeIcon can pick the right icon
 * when the name has no telling extension (an image named "scan"). Document/Link/Other say nothing
 * about the format, so the name decides alone.
 */
export function hyperMediaFileMime(fileType: MediaFileTypePB): string | undefined {
  switch (fileType) {
    case MediaFileTypePB.Image: return 'image/*';
    case MediaFileTypePB.Video: return 'video/*';
    case MediaFileTypePB.Audio: return 'audio/*';
    case MediaFileTypePB.Archive: return 'application/zip';
    case MediaFileTypePB.Text: return 'text/plain';
    default: return undefined;
  }
}
