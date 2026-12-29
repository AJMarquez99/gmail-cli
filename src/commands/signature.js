/** List the profile's signatures: the plain `signature` (name null) first, then the named ones. */
export async function runSignatureList(opts, deps) {
  const profile = deps.resolveProfile(opts.profile);
  const row = (name, sig) => ({
    name,
    default: name === profile.defaultSignature,
    text: Boolean(sig?.text),
    html: Boolean(sig?.html),
    images: Object.keys(sig?.images || {}),
  });
  const wanted = profile.defaultSignature;
  return {
    profile: profile.name,
    defaultSignature: wanted,
    // Every message that does not pick a signature is refused in this state, so point it out here.
    ...(wanted != null && !Object.hasOwn(profile.signatures, wanted) ? { defaultMissing: true } : {}),
    signatures: [
      ...(profile.signature ? [row(null, profile.signature)] : []),
      ...Object.entries(profile.signatures).map(([name, sig]) => row(name, sig)),
    ],
  };
}
