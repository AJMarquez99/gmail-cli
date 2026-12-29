import { isAbsolute } from 'node:path';
import { InvalidInputError } from './errors.js';

const MAX_IMAGE_BYTES = 1024 * 1024;
export const CONFIG_NAME = /^[A-Za-z0-9_-]+$/;

// Identified by contents, not extension: these files are read from outside attachRoot, so anything
// that is not really an image (a key file, a config) must never be embedded.
const IMAGE_TYPES = [
  { ext: 'png', contentType: 'image/png', magic: ['89504e470d0a1a0a'] },
  { ext: 'jpg', contentType: 'image/jpeg', magic: ['ffd8ff'] },
  { ext: 'gif', contentType: 'image/gif', magic: ['474946383761', '474946383961'] }, // GIF87a / GIF89a
];

const sniff = (content) => {
  const head = content.subarray(0, 8).toString('hex');
  return IMAGE_TYPES.find((t) => t.magic.some((m) => head.startsWith(m)));
};

// cid: references in a src or background attribute, or a CSS url() — not the text "cid:" in the signature's prose.
const CID_REF = /(?:\b(?:src|background)\s*=\s*["']?|\burl\(\s*["']?)\s*cid:([^"'\s>)]+)/gi;

/**
 * Load the images an HTML signature refers to as `cid:<name>` from `signature.images`, as inline
 * nodemailer attachments. Configured images the HTML does not use are not read. With no images
 * configured this is a no-op, so any pre-existing signature HTML passes through untouched.
 * `key` is the signature's config key, for error messages.
 * @returns {Array<{filename,content,cid,contentType,contentDisposition}>}
 */
export function loadSignatureImages({ html, images }, deps, key = 'signature') {
  if (images == null) return [];
  if (typeof images !== 'object' || Array.isArray(images)) {
    throw new InvalidInputError(`Signature images must be set by name: ${key}.images.<name> = <path>.`);
  }
  if (Object.keys(images).length === 0) return [];
  if (typeof html !== 'string') throw new InvalidInputError(`${key}.html must be text (got: ${JSON.stringify(html)}).`);
  const names = [...new Set([...html.matchAll(CID_REF)].map((m) => m[1]))];
  return names.map((name) => {
    if (!Object.hasOwn(images, name)) {
      throw new InvalidInputError(
        `The HTML signature uses cid:${name}, but no image is configured for it. Set one with \`gmail config set ${key}.images.${name} <path>\`.`,
      );
    }
    return loadImage(name, images[name], deps, key);
  });
}

function loadImage(name, path, deps, key) {
  const fail = (why) => { throw new InvalidInputError(`Signature image "${name}" (${key}.images) ${why}`); };
  if (typeof path !== 'string' || !isAbsolute(path)) fail(`needs an absolute path or one starting with ~/ (got: ${JSON.stringify(path)}).`);
  let content;
  try {
    const stat = deps.statFile(path);
    if (!stat.isFile()) fail(`is not a file: ${path}`);
    // Check the size BEFORE reading, so an oversized file is never pulled into memory.
    if (stat.size > MAX_IMAGE_BYTES) fail(`is ${(stat.size / 1048576).toFixed(1)}MB, over the 1MB limit: ${path}`);
    content = deps.readFileBytes(path);
  } catch (err) {
    if (err instanceof InvalidInputError) throw err;
    fail(err.code === 'ENOENT' ? `not found: ${path}` : `could not be read: ${path} (${err.code || err.message})`);
  }
  const type = sniff(content);
  if (!type) fail(`must be a PNG, JPEG or GIF file: ${path}`);
  // Named after the config key: the local filename is not the recipient's business.
  return {
    filename: `${name}.${type.ext}`, content, cid: name, contentType: type.contentType, contentDisposition: 'inline',
  };
}
