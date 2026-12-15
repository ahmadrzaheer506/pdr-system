/**
 * Signed-in user profile photos. PNG/JPEG on disk as
 * avatar-{userId}-{timestamp}-{hrtime}.png|jpg (legacy: avatar-{userId}.png).
 */
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { DATA_DIR } = require('./db');

const ALLOWED_MIME = Object.freeze({
  'image/jpeg': 'jpg',
  'image/png': 'png',
});

function normalizeUploadMime(mime) {
  const m = String(mime || '').toLowerCase();
  return m === 'image/jpg' ? 'image/jpeg' : m;
}

const MAX_BYTES = 2 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MIME[normalizeUploadMime(file.mimetype)]) {
      cb(new Error('Only PNG and JPEG photos are allowed'));
      return;
    }
    cb(null, true);
  },
});

function filesDir() {
  const dir = path.join(DATA_DIR, 'files');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function stemFor(userId) {
  return `avatar-${Number(userId)}`;
}

/** Legacy `avatar-4.png` plus versioned `avatar-4-1734….png` so each upload busts caches. */
function isOwnedAvatarName(userId, name) {
  const n = path.basename(String(name || ''));
  return new RegExp(`^avatar-${Number(userId)}(?:-\\d+(?:-\\d+)?)?\\.(png|jpg)$`, 'i').test(n);
}

function ownedAvatarPaths(userId) {
  const dir = filesDir();
  try {
    return fs.readdirSync(dir)
      .filter((name) => isOwnedAvatarName(userId, name))
      .map((name) => path.join(dir, name))
      .sort((a, b) => {
        try {
          return (fs.statSync(b).mtimeMs || 0) - (fs.statSync(a).mtimeMs || 0);
        } catch {
          return 0;
        }
      });
  } catch {
    return [];
  }
}

function unlinkQuiet(filePath) {
  try {
    fs.unlinkSync(filePath);
    return true;
  } catch {
    return false;
  }
}

function resolveAvatarPath(userId, avatarFile) {
  if (!avatarFile) return null;
  const owned = ownedAvatarPaths(userId);
  if (owned[0]) return owned[0];
  const named = path.join(filesDir(), path.basename(String(avatarFile)));
  if (isOwnedAvatarName(userId, named) && fs.existsSync(named)) return named;
  const legacy = ['png', 'jpg'].map((ext) => path.join(filesDir(), `${stemFor(userId)}.${ext}`));
  return legacy.find((p) => fs.existsSync(p)) || null;
}

function mimeForPath(filePath) {
  if (String(filePath).toLowerCase().endsWith('.jpg') || String(filePath).toLowerCase().endsWith('.jpeg')) {
    return 'image/jpeg';
  }
  return 'image/png';
}

function validateUpload(file) {
  if (!file || !file.buffer || !file.buffer.length) {
    return { error: 'File required', status: 400 };
  }
  const bytes = file.size || file.buffer.length;
  if (bytes > MAX_BYTES) {
    return { error: 'Photo must be 2MB or smaller', status: 400 };
  }
  const mime = normalizeUploadMime(file.mimetype);
  const ext = ALLOWED_MIME[mime];
  if (!ext) {
    return { error: 'Only PNG and JPEG photos are allowed', status: 400 };
  }
  return { ok: true, ext, bytes, mime };
}

/**
 * Replace any previous photo for this user.
 * @param {number} userId
 * @param {object} file multer file
 */
function saveAvatar(userId, file) {
  const check = validateUpload(file);
  if (check.error) return check;
  const destName = `${stemFor(userId)}-${Date.now()}-${process.hrtime.bigint()}.${check.ext}`;
  const dest = path.join(filesDir(), destName);
  fs.writeFileSync(dest, file.buffer);
  for (const old of ownedAvatarPaths(userId)) {
    if (old !== dest) unlinkQuiet(old);
  }
  return { ok: true, avatar_file: destName };
}

function removeAvatar(userId) {
  for (const old of ownedAvatarPaths(userId)) {
    unlinkQuiet(old);
  }
}

function handleUpload(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: 'Photo must be 2MB or smaller' });
    }
    return res.status(400).json({ error: err.message || 'Upload failed' });
  });
}

function sendAvatar(res, userId, avatarFile) {
  const filePath = resolveAvatarPath(userId, avatarFile);
  if (!filePath) return res.status(404).json({ error: 'Photo not found' });
  let body;
  try {
    body = fs.readFileSync(filePath);
  } catch {
    return res.status(404).json({ error: 'Photo not found' });
  }
  res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Content-Type', mimeForPath(filePath));
  res.setHeader('Content-Length', String(body.length));
  return res.end(body);
}

module.exports = {
  ALLOWED_MIME,
  MAX_BYTES,
  validateUpload,
  saveAvatar,
  removeAvatar,
  resolveAvatarPath,
  sendAvatar,
  handleUpload,
};
