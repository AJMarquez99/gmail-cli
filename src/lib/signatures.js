import { InvalidInputError } from './errors.js';

/**
 * Pick the signature for a message: `--signature <name>`, else the profile's `defaultSignature`,
 * else its plain `signature`. An unknown name throws instead of falling back, so a message never
 * goes out with a different signature than the one asked for.
 * @returns {{ name: string|null, key: string, sig: object }|null}  `key` is the config key it came from.
 */
export function selectSignature(profile, opts) {
  if (opts.noSignature || opts.signature === false) return null;
  const chosen = opts.signature ?? profile.defaultSignature;
  if (chosen == null) return profile.signature ? { name: null, key: 'signature', sig: profile.signature } : null;

  const signatures = profile.signatures || {};
  if (!Object.hasOwn(signatures, chosen)) {
    const names = Object.keys(signatures);
    const source = opts.signature == null ? 'defaultSignature is set to an unknown signature' : 'Unknown signature';
    throw new InvalidInputError(
      `${source} "${chosen}". ${names.length ? `Available: ${names.join(', ')}.` : 'This profile has no named signatures.'}`,
    );
  }
  const sig = signatures[chosen];
  if (sig == null || typeof sig !== 'object' || Array.isArray(sig)) {
    throw new InvalidInputError(`Signature "${chosen}" must have text, html or images: signatures.${chosen}.text, and so on.`);
  }
  return { name: chosen, key: `signatures.${chosen}`, sig };
}
