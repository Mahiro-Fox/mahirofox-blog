import path from 'path';

export const UPLOADS_DIR = path.join(process.cwd(), 'uploads');
export const BLOG_DIR = path.join(UPLOADS_DIR, 'content', 'blog');
export const GALLERY_DIR = path.join(UPLOADS_DIR, 'content', 'gallery');
export const PHOTO_DIR = path.join(UPLOADS_DIR, 'images', 'gallery');
export const OBUSCATOR_PHOTO_DIR = path.join(
  UPLOADS_DIR,
  'images',
  'obfuscator'
);
export const R18_PHOTO_DIR = path.join(UPLOADS_DIR, 'images', 'pixiv-r18');
export const MIDI_DIR = path.join(UPLOADS_DIR, 'midisongs');
export const VRCHAT_VIDEO_DIR = path.join(UPLOADS_DIR, 'videos', 'VRChat');
