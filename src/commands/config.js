import { dirname, isAbsolute } from 'node:path';
import { resolveSettingsPath } from '../config.js';
import { readJson, writeJson, getPath, setPath, unsetPath, coerce } from '../lib/jsonfile.js';
import { InvalidInputError, BoundaryLockedError } from '../lib/errors.js';
import { CONFIG_NAME } from '../lib/signature-images.js';

const KNOWN_KEYS = new Set([
  'fromName',
  'replyTo',
  'signature.text',
  'signature.html',
  'defaultSignature',
  'sendLog.enabled',
  'sendLog.logBody',
  'allowlist.enforce',
  'maxRecipients',
  'locked',
  'defaultProfile',
  'attachRoot',
  'credentialsPath',
  'allowlistPath',
  'sendLogPath',
  'rulesPath',
  'imap.host',
  'imap.port',
  'imap.connectionTimeout',
  'imap.greetingTimeout',
  'imap.socketTimeout',
]);

// Global (top-level-only) keys: read from the config root, never per profile. `locked` is only
// honored at the top level by isBoundaryLocked; `defaultProfile` selects among profiles.
const GLOBAL_KEYS = new Set(['locked', 'defaultProfile']);

/**
 * Compute the dotted key path to read/write in the config object.
 * A fully-qualified `profiles.<name>.<key>` is an absolute path (the profile must exist);
 * otherwise legacy uses the bare key and profile mode prefixes `profiles.<active>.` — except
 * GLOBAL_KEYS, which are always top-level (and rejected in fully-qualified form).
 */
function keyPath(profile, key, config) {
  if (key.startsWith('profiles.')) {
    const [, name, ...rest] = key.split('.');
    if (!name || rest.length === 0) {
      throw new InvalidInputError(`Key "${key}" must name a setting: profiles.<name>.<key>`);
    }
    if (GLOBAL_KEYS.has(rest[0])) {
      throw new InvalidInputError(
        `"${rest[0]}" is a global key, not a per-profile setting — use \`gmail config set ${rest.join('.')} ...\` (it is always written at the top level).`,
      );
    }
    if (!config.profiles?.[name]) {
      throw new InvalidInputError(
        `Unknown profile "${name}" — create it with \`gmail profile add ${name}\` first.`,
      );
    }
    return key;
  }
  if (profile.name === '(default)' || GLOBAL_KEYS.has(key.split('.')[0])) return key;
  return `profiles.${profile.name}.${key}`;
}

const bareKey = (key) => (key.startsWith('profiles.') ? key.split('.').slice(2).join('.') : key);

// Top-level settings that define the boundary: the allowlist (enforcement + which file), the
// credentials file, the attachment root, the fan-out cap, capability scope, profile topology,
// and the lock itself. `defaultProfile` is deliberately NOT here: switching among existing
// profiles is allowed while locked (it is what `profile use` / `--profile` already do). Matched on the FIRST segment of the bare key, so `allowlist.enforce` and
// a fully-qualified `profiles.<name>.allowlist.enforce` are both covered.
const BOUNDARY_KEYS = new Set([
  'allowlist',
  'allowlistPath',
  'credentialsPath',
  'attachRoot',
  'maxRecipients',
  'capabilities',
  'deny',
  'locked',
  'profiles',
]);

// `signature.images` (or anything under it) names local files to embed in outgoing mail, outside
// attachRoot, so it is a boundary setting, and so is any parent key whose change would drop the images.
// The same goes for named signatures (`signatures.<name>`). Only the text and html leaves, and
// `defaultSignature` (a choice among signatures the owner already set up), stay open while locked.
const isSignatureKey = (bare) => /^signatures?(\.|$)/.test(bare);
const isSignatureContent = (bare) => /^(signature|signatures\.[^.]+)\.(text|html)$/.test(bare);
const isBoundaryKey = (bare) =>
  BOUNDARY_KEYS.has(bare.split('.')[0]) || (isSignatureKey(bare) && !isSignatureContent(bare));

function refuseIfLocked(key, deps) {
  if (isBoundaryKey(bareKey(key)) && deps.isBoundaryLocked?.()) {
    throw new BoundaryLockedError(`changing the boundary setting "${key}"`);
  }
}

// `maxRecipients` bypasses the generic true/false-or-string coercion: it must resolve to an
// integer >= 1, stored as a NUMBER, or resolveProfile's `total > max` check silently never fires
// (e.g. a typo'd "abc" coerces via Number() to NaN, and every comparison against NaN is false).
function coerceMaxRecipients(key, value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) {
    throw new InvalidInputError(`"${key}" must be an integer >= 1 (got: ${JSON.stringify(value)}).`);
  }
  return n;
}

// `locked` must be a real boolean: isBoundaryLocked checks `config.locked === true`, so a string
// like "1" or "yes" would be written and silently leave the boundary unlocked.
function coerceLocked(key, value) {
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new InvalidInputError(`"${key}" must be true or false (got: ${JSON.stringify(value)}).`);
}

function coerceSignatureImage(key, value, image = bareKey(key).slice('signature.images.'.length)) {
  if (!CONFIG_NAME.test(image)) {
    throw new InvalidInputError(
      `"${key}" must end in images.<name>, where <name> uses only letters, digits, "-" and "_".`,
    );
  }
  if (!value.startsWith('~/') && !isAbsolute(value)) {
    throw new InvalidInputError(`"${key}" must be an absolute path or start with ~/ (got: ${JSON.stringify(value)}).`);
  }
  return value;
}

// `signatures.<name>.…` is checked strictly: a typo there would otherwise be written and then ignored.
// Text and HTML stay strings, so a value of "true" is not turned into a boolean.
function coerceNamedSignature(key, value) {
  const [, name, field, ...rest] = bareKey(key).split('.');
  if (CONFIG_NAME.test(name ?? '')) {
    if (field === 'images') return coerceSignatureImage(key, value, rest.join('.'));
    if ((field === 'text' || field === 'html') && rest.length === 0) return value;
  }
  throw new InvalidInputError(
    `"${key}" must be signatures.<name>.text, .html or .images.<image>, where <name> uses only letters, digits, "-" and "_".`,
  );
}

function coerceSignatureName(key, value) {
  if (CONFIG_NAME.test(value)) return value;
  throw new InvalidInputError(`"${key}" must be a signature name: letters, digits, "-" and "_" (got: ${JSON.stringify(value)}).`);
}

const VALIDATORS = { maxRecipients: coerceMaxRecipients, locked: coerceLocked, defaultSignature: coerceSignatureName };

function validatorFor(bare) {
  if (/^signatures(\.|$)/.test(bare)) return coerceNamedSignature;
  if (/^signature\.images(\.|$)/.test(bare)) return coerceSignatureImage;
  return VALIDATORS[bare];
}

export async function runConfigSet(opts, deps) {
  const { key, value } = opts;
  refuseIfLocked(key, deps);
  const profile = deps.resolveProfile(opts.profile);
  const path = resolveSettingsPath(deps.env);
  const config = readJson(path, { readFile: deps.readFile });
  const validate = validatorFor(bareKey(key));
  const v = validate ? validate(key, value) : coerce(value);
  const kp = keyPath(profile, key, config);
  const next = setPath(config, kp, v);
  const unknownKey = (!validate && !KNOWN_KEYS.has(bareKey(key))) || undefined;
  deps.ensureDir(dirname(path));
  writeJson(path, next, { writeFile: deps.writeFile, mode: 0o600, chmod: deps.chmod, warn: deps.warn });
  return { key, value: v, ...(unknownKey ? { unknownKey: true } : {}), config: next };
}

export async function runConfigGet(opts, deps) {
  const { key } = opts;
  const profile = deps.resolveProfile(opts.profile);
  const path = resolveSettingsPath(deps.env);
  const config = readJson(path, { readFile: deps.readFile });
  if (profile.name === '(default)') {
    if (key) {
      return { key, value: getPath(config, keyPath(profile, key, config)) };
    }
    return { config };
  }
  // Profile mode
  if (key) {
    return { key, value: getPath(config, keyPath(profile, key, config)) };
  }
  return { profile: profile.name, config: getPath(config, `profiles.${profile.name}`) ?? {} };
}

export async function runConfigUnset(opts, deps) {
  const { key } = opts;
  refuseIfLocked(key, deps);
  const profile = deps.resolveProfile(opts.profile);
  const path = resolveSettingsPath(deps.env);
  const config = readJson(path, { readFile: deps.readFile });
  const kp = keyPath(profile, key, config);
  const next = unsetPath(config, kp);
  deps.ensureDir(dirname(path));
  writeJson(path, next, { writeFile: deps.writeFile, mode: 0o600, chmod: deps.chmod, warn: deps.warn });
  return { key, action: 'unset', config: next };
}
