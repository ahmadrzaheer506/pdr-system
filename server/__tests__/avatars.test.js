const fs = require('fs');
const path = require('path');

jest.mock('../db', () => {
  const nodePath = require('path');
  const nodeFs = require('fs');
  const nodeOs = require('os');
  const dir = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'pdr-avatar-'));
  return { DATA_DIR: dir };
});

const { DATA_DIR } = require('../db');
const avatars = require('../avatars');

describe('user avatars', () => {
  test('accepts PNG/JPEG up to 2MB and rejects other types', () => {
    expect(avatars.MAX_BYTES).toBe(2 * 1024 * 1024);
    expect(Object.keys(avatars.ALLOWED_MIME).sort()).toEqual(['image/jpeg', 'image/png']);
    expect(avatars.validateUpload({
      buffer: Buffer.from([0x89, 0x50]),
      mimetype: 'image/png',
      size: 12,
    }).ok).toBe(true);
    expect(avatars.validateUpload({
      buffer: Buffer.from('x'),
      mimetype: 'image/webp',
      size: 1,
    }).error).toMatch(/PNG and JPEG/);
    expect(avatars.validateUpload({
      buffer: Buffer.from([0xff, 0xd8]),
      mimetype: 'image/jpg',
      size: 2,
    }).ok).toBe(true);
  });

  test('saveAvatar writes a versioned avatar-{id}-{ts}.png', () => {
    const saved = avatars.saveAvatar(4, {
      buffer: Buffer.from('png-bytes'),
      mimetype: 'image/png',
      size: 9,
    });
    expect(saved.avatar_file).toMatch(/^avatar-4-\d+-\d+\.png$/);
    const dest = path.join(DATA_DIR, 'files', saved.avatar_file);
    expect(fs.existsSync(dest)).toBe(true);
    expect(avatars.resolveAvatarPath(4, saved.avatar_file)).toBe(dest);
  });

  test('a later save replaces the previous file and uses a new name', () => {
    const first = avatars.saveAvatar(4, {
      buffer: Buffer.from('first'),
      mimetype: 'image/png',
      size: 5,
    });
    const second = avatars.saveAvatar(4, {
      buffer: Buffer.from('second'),
      mimetype: 'image/png',
      size: 6,
    });
    expect(second.avatar_file).not.toBe(first.avatar_file);
    expect(fs.existsSync(path.join(DATA_DIR, 'files', first.avatar_file))).toBe(false);
    expect(fs.existsSync(path.join(DATA_DIR, 'files', second.avatar_file))).toBe(true);
  });

  test('removeAvatar deletes versioned and legacy files', () => {
    const saved = avatars.saveAvatar(4, {
      buffer: Buffer.from('png-bytes'),
      mimetype: 'image/png',
      size: 9,
    });
    const legacy = path.join(DATA_DIR, 'files', 'avatar-4.png');
    fs.writeFileSync(legacy, 'old');
    avatars.removeAvatar(4);
    expect(fs.existsSync(path.join(DATA_DIR, 'files', saved.avatar_file))).toBe(false);
    expect(fs.existsSync(legacy)).toBe(false);
  });

  test('resolveAvatarPath still finds a legacy avatar-{id}.png', () => {
    const legacy = path.join(DATA_DIR, 'files', 'avatar-4.png');
    fs.mkdirSync(path.dirname(legacy), { recursive: true });
    fs.writeFileSync(legacy, 'old');
    expect(avatars.resolveAvatarPath(4, 'avatar-4.png')).toBe(legacy);
  });

  test('resolveAvatarPath prefers the newest owned file when the named file is gone', () => {
    const dir = path.join(DATA_DIR, 'files');
    fs.mkdirSync(dir, { recursive: true });
    const older = path.join(dir, 'avatar-7-1-1.png');
    const newer = path.join(dir, 'avatar-7-9-9.png');
    fs.writeFileSync(older, 'old');
    fs.writeFileSync(newer, 'new');
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(older, past, past);
    expect(avatars.resolveAvatarPath(7, 'avatar-7-missing.png')).toBe(newer);
  });

  test('resolveAvatarPath serves the newest file even if an older named file is still on disk', () => {
    const dir = path.join(DATA_DIR, 'files');
    fs.mkdirSync(dir, { recursive: true });
    const older = path.join(dir, 'avatar-8-1-1.png');
    const newer = path.join(dir, 'avatar-8-9-9.png');
    fs.writeFileSync(older, 'old');
    fs.writeFileSync(newer, 'new');
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(older, past, past);
    expect(avatars.resolveAvatarPath(8, 'avatar-8-1-1.png')).toBe(newer);
  });

  test('resolveAvatarPath does not revive leftover files after the photo is cleared', () => {
    const dir = path.join(DATA_DIR, 'files');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'avatar-10-9-9.png'), 'leftover');
    expect(avatars.resolveAvatarPath(10, null)).toBeNull();
    expect(avatars.resolveAvatarPath(10, '')).toBeNull();
  });

  test('sendAvatar writes the file bytes without sendFile (avoids Windows file locks)', () => {
    const dest = avatars.saveAvatar(9, {
      buffer: Buffer.from('png-bytes'),
      mimetype: 'image/png',
      size: 9,
    });
    const headers = {};
    const res = {
      setHeader: (k, v) => { headers[k] = v; },
      end: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    avatars.sendAvatar(res, 9, dest.avatar_file);
    expect(res.end).toHaveBeenCalledWith(Buffer.from('png-bytes'));
    expect(headers['Cache-Control']).toMatch(/no-store/);
    expect(headers['Content-Type']).toBe('image/png');
  });
});
