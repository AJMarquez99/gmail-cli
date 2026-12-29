import { describe, it, expect, vi } from 'vitest';
import { buildMessage } from '../src/compose.js';
import { resolveProfile } from '../src/profile.js';
import { buildProgram } from '../src/cli.js';
import { runSend } from '../src/commands/send.js';
import { runSignatureList } from '../src/commands/signature.js';
import { runConfigSet, runConfigUnset } from '../src/commands/config.js';
import { TOOLS } from '../src/mcp/tools.js';

const PNG = Buffer.from('89504e470d0a1a0a0000', 'hex');
const rcpt = { to: ['a@x.com'], cc: [], bcc: [] };
const env = { HOME: '/h' };
const CONFIG = {
  signature: { text: '-- Plain', html: '<p>Plain</p>' },
  signatures: {
    short: { text: '-- Short' },
    sales: { text: '-- Sales', html: '<p>Sales</p><img src="cid:logo">', images: { logo: '~/logo.png' } },
  },
};
const profileOf = (config) => resolveProfile({ env, config });
function deps(config = CONFIG) {
  return {
    env, cwd: () => '/work', realpath: (p) => p, warn: vi.fn(),
    statFile: vi.fn(() => ({ isFile: () => true, size: PNG.length })),
    readFileBytes: vi.fn(() => PNG),
    resolveProfile: (name) => resolveProfile({ env, config, name }),
    resolveCredentials: () => ({ user: 'me@x.com', appPassword: 'x' }),
    loadAllowlist: () => ({ recipients: [] }),
  };
}
const build = (opts, config = CONFIG, d = deps(config)) =>
  buildMessage(rcpt, { body: 'hi', ...opts }, { profile: profileOf(config), creds: { user: 'me@x.com' } }, d);
const caught = (fn) => { try { fn(); } catch (e) { return e; } return null; };

describe('choosing a signature', () => {
  it('uses the plain signature when nothing is chosen', () => {
    expect(build({}).message.text).toBe('hi\n\n-- Plain');
  });
  it('uses the named one, with its own images', () => {
    const d = deps();
    const { message } = build({ html: '<p>hi</p>', signature: 'sales' }, CONFIG, d);
    expect(message.text).toBe('hi\n\n-- Sales');
    expect(message.html).toBe('<p>hi</p><p>Sales</p><img src="cid:logo">');
    expect(message.attachments).toMatchObject([{ cid: 'logo', filename: 'logo.png' }]);
    expect(d.readFileBytes).toHaveBeenCalledWith('/h/logo.png');
  });
  it('defaultSignature replaces the plain one, and a named choice overrides it', () => {
    const c = { ...CONFIG, defaultSignature: 'sales' };
    expect(build({}, c).message.text).toBe('hi\n\n-- Sales');
    expect(build({ signature: 'short' }, c).message.text).toBe('hi\n\n-- Short');
  });
  it.each([{ signature: false }, { noSignature: true }, { noSignature: true, signature: 'sales' }])(
    'adds none for %o, even with a default', (opts) => {
      expect(build(opts, { ...CONFIG, defaultSignature: 'sales' }).message.text).toBe('hi');
    });
  it.each(['nope', '', 'constructor'])('rejects the unknown name "%s" and lists the valid ones', (signature) => {
    const err = caught(() => build({ signature }));
    expect(err.exitCode).toBe(2);
    expect(err.message).toMatch(/short, sales/);
  });
  it('says so when no named signatures exist', () => {
    const err = caught(() => build({ signature: 'x' }, {}));
    expect(err.exitCode).toBe(2);
    expect(err.message).toMatch(/no named signatures/i);
  });
  it('rejects a defaultSignature that does not exist rather than falling back', () => {
    const err = caught(() => build({}, { ...CONFIG, defaultSignature: 'gone' }));
    expect(err.exitCode).toBe(2);
    expect(err.message).toMatch(/defaultSignature.*gone/);
  });
  it.each([['a string', 'x'], ['null', null], ['a list', []]])('rejects a signature stored as %s', (_n, bad) => {
    expect(caught(() => build({ signature: 'bad' }, { signatures: { bad } }))?.exitCode).toBe(2);
  });
  it.each([
    ['HTML only', { html: '<p>x</p>', body: undefined }, 'short', 'HTML'],
    ['markdown (text and HTML)', { markdown: true }, 'short', 'HTML'],
    ['HTML plus text, as in a quoted reply', { html: '<p>x</p>' }, 'short', 'HTML'],
    ['plain text', {}, 'web', 'plain-text'],
  ])('warns when the signature is missing from the body people see: %s', (_n, opts, signature, kind) => {
    const c = { signatures: { ...CONFIG.signatures, web: { html: '<p>Web</p>' } } };
    const d = deps(c);
    expect(build({ ...opts, signature }, c, d).signatureName).toBeNull();
    expect(d.warn).toHaveBeenCalledTimes(1);
    expect(d.warn).toHaveBeenCalledWith(expect.stringContaining(`"${signature}" has no ${kind} version`));
    const viaDefault = deps(c);
    build(opts, { ...c, defaultSignature: signature }, viaDefault);
    expect(viaDefault.warn).toHaveBeenCalledTimes(1);
  });
  it('does not warn when the visible body is signed', () => {
    const d = deps();
    expect(build({ signature: 'short' }, CONFIG, d).signatureName).toBe('short');
    expect(build({ signature: 'sales', markdown: true }, CONFIG, d).signatureName).toBe('sales');
    build({ markdown: true }, { signature: { text: 'x' } }, d); // plain signature: unchanged, silent
    expect(d.warn).not.toHaveBeenCalled();
  });
  it('says there is no body to sign rather than blaming the signature', () => {
    const d = deps();
    build({ body: undefined, signature: 'sales' }, CONFIG, d);
    expect(d.warn).toHaveBeenCalledWith(expect.stringMatching(/no body.*"sales" was not added/));
  });
  it('names the right config key in image errors', () => {
    const c = { signatures: { s: { html: '<img src="cid:a">', images: { b: '/b.png' } } } };
    expect(caught(() => build({ html: 'x', signature: 's' }, c)).message).toMatch(/signatures\.s\.images\.a /);
  });
});

describe('profiles', () => {
  it('expands ~ in the images of a named signature inside a profile', () => {
    const config = { profiles: { a: { signatures: CONFIG.signatures } } };
    expect(resolveProfile({ env, config, name: 'a' }).signatures.sales.images).toEqual({ logo: '/h/logo.png' });
  });
  it('each profile has its own signatures and default', () => {
    const config = { profiles: { a: { signatures: { x: { text: 'A' } }, defaultSignature: 'x' }, b: {} } };
    expect(resolveProfile({ env, config, name: 'a' })).toMatchObject({ signatures: { x: { text: 'A' } }, defaultSignature: 'x' });
    expect(resolveProfile({ env, config, name: 'b' })).toMatchObject({ signatures: {}, defaultSignature: null });
  });
});

describe('command line and MCP', () => {
  const run = async (args, d) => {
    const out = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out.push(s); return true; });
    try { await buildProgram(d).parseAsync(['node', 'gmail', ...args]); } finally { spy.mockRestore(); }
    return out.join('');
  };
  const send = ['send', '--to', 'me@x.com', '--body', 'hi', '--dry-run'];
  it.each([[[], '-- Plain', undefined], [['--signature', 'short'], '-- Short', 'short'], [['--no-signature'], null, undefined]])(
    'send %o', async (flags, want, name) => {
      const res = JSON.parse(await run([...send, ...flags], deps()));
      expect(res.textPreview).toBe(want ? `hi\n\n${want}` : 'hi');
      expect(res.signature).toBe(name);
    });
  it.each(['send', 'reply', 'forward', 'draft create'])('%s accepts --signature and --no-signature', (path) => {
    const cmd = path.split(' ').reduce((c, n) => c.commands.find((x) => x.name() === n), buildProgram(deps()));
    const flags = cmd.options.map((o) => o.long);
    expect(flags).toContain('--signature');
    expect(flags).toContain('--no-signature');
    expect(cmd.opts().signature).toBeUndefined();
  });
  it('gmail_send can choose one but no MCP tool can edit them', async () => {
    const tool = TOOLS.find((t) => t.name === 'gmail_send');
    expect(tool.inputSchema).toHaveProperty('signature');
    expect(TOOLS.filter((t) => /config|signature/.test(`${t.name} ${t.capabilityPath}`))).toEqual([]);
    const res = await runSend(tool.mapArgs({ to: ['me@x.com'], body: 'hi', signature: 'short', dry_run: true }), deps());
    expect(res.textPreview).toContain('-- Short');
  });
  it('signature list reports a default that does not exist', async () => {
    const d = deps({ ...CONFIG, defaultSignature: 'gone' });
    expect(await runSignatureList({}, d)).toMatchObject({ defaultSignature: 'gone', defaultMissing: true });
    expect(await run(['--format', 'table', 'signature', 'list'], d)).toMatch(/default "gone" does not exist/);
    expect(await runSignatureList({}, deps())).not.toHaveProperty('defaultMissing');
  });
  it('signature list', async () => {
    const d = deps({ ...CONFIG, defaultSignature: 'sales' });
    expect((await runSignatureList({}, d)).signatures).toEqual([
      { name: null, default: false, text: true, html: true, images: [] },
      { name: 'short', default: false, text: true, html: false, images: [] },
      { name: 'sales', default: true, text: true, html: true, images: ['logo'] },
    ]);
    const table = await run(['--format', 'table', 'signature', 'list'], d);
    expect(table).toMatch(/\* sales\s+text, html, images: logo/);
    expect((await runSignatureList({}, deps())).signatures[0]).toMatchObject({ name: null, default: true });
    expect((await runSignatureList({}, deps({}))).signatures).toEqual([]);
    expect(await run(['--format', 'table', 'signature', 'list'], deps({}))).toMatch(/no signatures/);
  });
});

describe('config keys', () => {
  function cfgDeps(config = {}, locked = false) {
    return { ...deps(config), readFile: () => JSON.stringify(config), writeFile: vi.fn(), ensureDir: vi.fn(), chmod: vi.fn(), isBoundaryLocked: () => locked };
  }
  const written = (d) => JSON.parse(d.writeFile.mock.calls[0][1]);
  it.each([
    ['signatures.sales.text', '-- S', { signatures: { sales: { text: '-- S' } } }],
    ['signatures.images.images.logo', '/l.png', { signatures: { images: { images: { logo: '/l.png' } } } }],
    ['signatures.sales.html', 'true', { signatures: { sales: { html: 'true' } } }],
    ['signatures.sales.images.logo', '~/l.png', { signatures: { sales: { images: { logo: '~/l.png' } } } }],
    ['defaultSignature', 'sales', { defaultSignature: 'sales' }],
  ])('sets %s as a known key', async (key, value, want) => {
    const d = cfgDeps();
    expect((await runConfigSet({ key, value }, d)).unknownKey).toBeFalsy();
    expect(written(d)).toEqual(want);
  });
  it.each([
    ['signatures', 'x'], ['signatures.sales', 'x'], ['signatures.sales.', 'x'], ['signatures.my sig.text', 'x'],
    ['signatures.sales.txt', 'x'], ['signatures.sales.text.more', 'x'], ['signatures.sales.images', '/l.png'],
    ['signatures.sales.images.logo', 'l.png'], ['signatures.sales.images.a.images.b', '/l.png'], ['defaultSignature', 'my sig'], ['profiles.w.signatures.sales.images.logo', 'l.png'],
  ])('rejects %s = %s with exit 2 and writes nothing', async (key, value) => {
    const d = cfgDeps({ profiles: { w: {} } });
    expect((await runConfigSet({ key, value }, d).catch((e) => e)).exitCode).toBe(2);
    expect(d.writeFile).not.toHaveBeenCalled();
  });
  it.each(['signatures', 'signatures.sales', 'signatures.sales.images', 'signatures.sales.images.logo',
    'signatures.a.b.images.logo', 'profiles.w.signatures.sales', 'profiles.w.signatures.sales.images.logo'])(
    'refuses set and unset of %s while locked (exit 3)', async (key) => {
      const d = cfgDeps({ profiles: { w: {} } }, true);
      expect((await runConfigSet({ key, value: '/x.png' }, d).catch((e) => e)).exitCode).toBe(3);
      expect((await runConfigUnset({ key }, d).catch((e) => e)).exitCode).toBe(3);
      expect(d.writeFile).not.toHaveBeenCalled();
    });
  it.each([['signatures.sales.text', 'x'], ['defaultSignature', 'sales']])('still allows %s while locked', async (key, value) => {
    const d = cfgDeps({}, true);
    await runConfigSet({ key, value }, d);
    expect(d.writeFile).toHaveBeenCalled();
  });
});
