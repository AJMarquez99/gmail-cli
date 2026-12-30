import { describe, it, expect, vi } from 'vitest';
import { simpleParser } from 'mailparser';
import { buildMessage, buildRawMime } from '../src/compose.js';
import { resolveProfile } from '../src/profile.js';
import { runSend } from '../src/commands/send.js';
import { runDraftCreate, runDraftSend } from '../src/commands/draft.js';
import { TOOLS } from '../src/mcp/tools.js';
import { runReply, runForward } from '../src/commands/reply.js';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const JPG = Buffer.from('ffd8ffe000104a464946', 'hex');
const GIF = Buffer.from('GIF89a....');
const GIF87 = Buffer.from('GIF87a....');
const HTML_SIG = '<p>Me</p><img src="cid:logo" width="100">';
const rcpt = { to: ['a@x.com'], cc: [], bcc: [] };
const HTML = { subject: 's', body: 'hi', html: '<p>hi</p>' };

function fsDeps(files = { '/img/logo.png': PNG }) {
  return {
    cwd: () => '/work',
    realpath: (p) => p,
    statFile: vi.fn((p) => {
      if (!(p in files)) throw Object.assign(new Error('nope'), { code: 'ENOENT' });
      return { isFile: () => true, size: files[p].length };
    }),
    readFileBytes: vi.fn((p) => files[p]),
  };
}
const ctx = (signature, extra = {}) => ({ profile: { signature, ...extra }, creds: { user: 'me@x.com' } });
const sig = (images = { logo: '/img/logo.png' }, html = HTML_SIG) => ({ text: '-- Me', html, images });

describe('buildMessage — signature images', () => {
  it('embeds a referenced image inline, named after the config key rather than the local file', () => {
    const { message, signatureImages, attachmentsOut } =
      buildMessage(rcpt, HTML, ctx(sig({ logo: '/img/private-name.png' })), fsDeps({ '/img/private-name.png': PNG }));
    expect(message.attachments).toEqual([
      { filename: 'logo.png', content: PNG, cid: 'logo', contentType: 'image/png', contentDisposition: 'inline' },
    ]);
    expect(signatureImages).toEqual([{ filename: 'logo.png', bytes: PNG.length }]);
    expect(attachmentsOut).toEqual([]);
  });
  it.each([['image/jpeg', 'jpg', JPG], ['image/gif', 'gif', GIF], ['image/gif', 'gif', GIF87]])('detects %s from file contents', (type, ext, bytes) => {
    const { message } = buildMessage(rcpt, HTML, ctx(sig()), fsDeps({ '/img/logo.png': bytes }));
    expect(message.attachments[0]).toMatchObject({ contentType: type, filename: `logo.${ext}` });
  });
  it('applies to --markdown too', () => {
    const { message } = buildMessage(rcpt, { body: 'hi', markdown: true }, ctx(sig()), fsDeps());
    expect(message.attachments).toHaveLength(1);
  });
  it.each([
    ['single quotes', "<img src='cid:logo'>"], ['no quotes', '<img src=cid:logo>'],
    ['CSS url()', '<div style="background:url(cid:logo)"></div>'], ['a background attribute', '<table background="cid:logo">'],
  ])('finds the reference with %s', (_n, html) => {
    expect(buildMessage(rcpt, HTML, ctx(sig(undefined, html)), fsDeps()).message.attachments).toHaveLength(1);
  });
  it('embeds an image once even when it is referenced twice', () => {
    const { message } = buildMessage(rcpt, HTML, ctx(sig(undefined, HTML_SIG + HTML_SIG)), fsDeps());
    expect(message.attachments).toHaveLength(1);
  });
  it.each([
    ['--no-signature', { ...HTML, noSignature: true }, sig()],
    ['--no-signature (commander form)', { ...HTML, signature: false }, sig()],
    ['a text-only message', { body: 'hi' }, sig()],
    ['an image the signature does not use', HTML, sig({ logo: '/img/logo.png' }, '<p>Me</p>')],
    ['a remote-URL signature', HTML, { html: '<img src="https://example.com/l.png">' }],
    ['a cid signature with no images configured', HTML, { html: HTML_SIG }],
    ['a cid signature after the last image was unset', HTML, sig({})],
  ])('attaches nothing and reads no file for %s', (_n, opts, signature) => {
    const d = fsDeps();
    const { message } = buildMessage(rcpt, opts, ctx(signature), d);
    expect(message.attachments).toBeUndefined();
    expect(d.statFile).not.toHaveBeenCalled();
    expect(d.readFileBytes).not.toHaveBeenCalled();
  });

  const fails = (images, files, html) => {
    try { buildMessage(rcpt, HTML, ctx(sig(images, html)), fsDeps(files)); } catch (e) { return e; }
    return null;
  };
  it.each([
    ['a missing file', { logo: '/img/gone.png' }, {}, /logo.*not found.*\/img\/gone\.png/],
    ['a file that is not an image', { logo: '/k' }, { '/k': Buffer.from('-----BEGIN PRIVATE KEY-----') }, /PNG, JPEG or GIF/],
    ['an image signature that is not at the start', { logo: '/k' }, { '/k': Buffer.concat([Buffer.alloc(1), JPG]) }, /PNG, JPEG or GIF/],
    ['non-text signature HTML', { logo: '/img/logo.png' }, {}, /signature\.html must be text/, true],
    ['an empty file', { logo: '/k' }, { '/k': Buffer.alloc(0) }, /PNG, JPEG or GIF/],
    ['a relative path', { logo: 'img/logo.png' }, {}, /absolute path/],
    ['a non-string path', { logo: 5 }, {}, /absolute path/],
    ['an unconfigured name', { other: '/img/logo.png' }, { '/img/logo.png': PNG }, /cid:logo.*signature\.images\.logo/],
    ['an inherited property name', { other: '/x' }, {}, /cid:constructor/, '<img src="cid:constructor">'],
    ['a list instead of names', [{ cid: 'logo', path: '/img/logo.png' }], {}, /signature\.images\.<name>/],
  ])('rejects %s with exit 2', (_n, images, files, msg, html) => {
    const err = fails(images, files, html);
    expect(err?.exitCode).toBe(2);
    expect(err.message).toMatch(msg);
  });
  it('rejects an oversized image without reading it', () => {
    const d = fsDeps({ '/img/logo.png': Buffer.concat([PNG, Buffer.alloc(1024 * 1024)]) });
    expect(() => buildMessage(rcpt, HTML, ctx(sig()), d)).toThrow(/1MB/);
    expect(d.readFileBytes).not.toHaveBeenCalled();
  });
  it('reports an unreadable file with exit 2', () => {
    const d = fsDeps();
    d.readFileBytes = () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); };
    let err; try { buildMessage(rcpt, HTML, ctx(sig()), d); } catch (e) { err = e; }
    expect(err.exitCode).toBe(2);
    expect(err.message).toMatch(/logo.*EACCES/);
  });
  it('is exempt from attachRoot while --attach stays confined to it', () => {
    const c = ctx(sig(), { attachRoot: '/work' });
    expect(buildMessage(rcpt, HTML, c, fsDeps()).message.attachments).toHaveLength(1);
    expect(() => buildMessage(rcpt, { ...HTML, attach: ['/img/logo.png'] }, c, fsDeps())).toThrow(/outside/);
  });
  it('counts toward the 25MB total', () => {
    const files = { '/img/logo.png': PNG, '/work/big.bin': { length: 25 * 1024 * 1024 } };
    expect(() => buildMessage(rcpt, { ...HTML, attach: ['big.bin'] }, ctx(sig()), fsDeps(files))).toThrow(/25MB/);
  });
  it('round-trips as a related inline part next to a normal attachment', async () => {
    const { message } = buildMessage(rcpt, { ...HTML, attach: ['a.txt'] }, ctx(sig()),
      fsDeps({ '/img/logo.png': PNG, '/work/a.txt': Buffer.from('hello') }));
    const p = await simpleParser(await buildRawMime(message), { skipImageLinks: true });
    const logo = p.attachments.find((a) => a.cid === 'logo');
    expect(logo).toMatchObject({ related: true, contentDisposition: 'inline', contentType: 'image/png' });
    expect(logo.content.equals(PNG)).toBe(true);
    expect(p.attachments.find((a) => a.filename === 'a.txt').related).toBeFalsy();
    expect(p.html).toContain('src="cid:logo"');
  });
});

describe('resolveProfile — signature.images', () => {
  const env = { HOME: '/h' };
  it('expands ~ in legacy and profile mode', () => {
    const signature = { html: 'x', images: { logo: '~/logo.png' } };
    const want = { html: 'x', images: { logo: '/h/logo.png' } };
    expect(resolveProfile({ env, config: { signature } }).signature).toEqual(want);
    expect(resolveProfile({ env, config: { profiles: { p: { signature } } } }).signature).toEqual(want);
  });
  it('leaves a signature without images untouched', () => {
    const signature = { html: 'x' };
    expect(resolveProfile({ env, config: { signature } }).signature).toBe(signature);
  });
});

describe('commands carry the signature image', () => {
  const original = [
    'From: bob@x.com', 'To: me@x.com', 'Subject: Hello', 'Message-ID: <1@x>', 'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary=b', '', '--b', 'Content-Type: text/plain', '', 'original', '--b',
    'Content-Type: text/plain; name=orig.txt', 'Content-Disposition: attachment; filename=orig.txt', '', 'data', '--b--', '',
  ].join('\r\n');

  function cmdDeps(source = original) {
    const sent = [], appended = [];
    const client = {
      connect: async () => {}, logout: async () => {}, close: () => {},
      getMailboxLock: async () => ({ release: () => {} }),
      mailboxOpen: async () => ({}),
      fetchOne: async () => ({ uid: 7, source: Buffer.from(source) }),
      async *fetch() { yield { uid: 7, source: Buffer.from(source) }; },
      append: async (_m, raw) => { appended.push(raw); return { uid: 9 }; },
      messageDelete: async () => true,
      messageMove: async (uid) => ({ uidMap: new Map([[uid, uid + 900]]) }),
      search: async () => [],
    };
    return {
      ...fsDeps(), sent, appended,
      resolveProfile: () => ({ name: 'p', legacy: true, signature: sig(), signatures: { short: { text: '-- Short' } }, sendLog: { enabled: false }, imap: {}, allowlistEnforce: true }),
      resolveCredentials: () => ({ user: 'me@x.com', appPassword: 'x' }),
      loadAllowlist: () => ({ recipients: [{ email: 'bob@x.com' }] }),
      createImapClient: () => client,
      parseMessage: (s) => simpleParser(s),
      createTransport: () => ({ sendMail: async (m) => { sent.push(m); return { messageId: 'm', accepted: [] }; } }),
    };
  }
  const cids = (m) => (m.attachments || []).map((a) => a.cid).filter(Boolean);
  const inlineOf = async (raw) => (await simpleParser(raw)).attachments.filter((a) => a.related).map((a) => a.cid);

  it('send, and --dry-run reports it', async () => {
    const d = cmdDeps();
    await runSend({ to: 'bob@x.com', ...HTML }, d);
    expect(cids(d.sent[0])).toEqual(['logo']);
    const dry = await runSend({ to: 'bob@x.com', ...HTML, dryRun: true }, d);
    expect(dry.signatureImages).toEqual([{ filename: 'logo.png', bytes: PNG.length }]);
    expect(await runSend({ to: 'bob@x.com', body: 'x', dryRun: true }, d)).not.toHaveProperty('signatureImages');
  });
  it('the gmail_send MCP tool', async () => {
    const d = cmdDeps();
    const tool = TOOLS.find((t) => t.name === 'gmail_send');
    await tool.command(tool.mapArgs({ to: ['bob@x.com'], body: 'hi', markdown: true }), d);
    expect(cids(d.sent[0])).toEqual(['logo']);
  });
  it('draft create, and the image survives draft send byte for byte', async () => {
    const d = cmdDeps();
    await runDraftCreate({ to: 'bob@x.com', ...HTML }, d);
    expect(await inlineOf(d.appended[0])).toEqual(['logo']);
    const d2 = cmdDeps(d.appended[0]);
    await runDraftSend({ uid: 7 }, d2);
    expect(d2.sent[0].raw.equals(d.appended[0])).toBe(true);
  });
  it('reply and reply --draft', async () => {
    const d = cmdDeps();
    await runReply({ uid: 7, body: 'ok', markdown: true }, d);
    expect(cids(d.sent[0])).toEqual(['logo']);
    await runReply({ uid: 7, body: 'ok', markdown: true, draft: true }, d);
    expect(await inlineOf(d.appended[0])).toEqual(['logo']);
  });
  it('draft create, reply, reply --draft and forward use the --signature that was chosen', async () => {
    const d = cmdDeps();
    await runDraftCreate({ to: 'bob@x.com', body: 'hi', signature: 'short' }, d);
    await runReply({ uid: 7, body: 'hi', signature: 'short', draft: true }, d);
    await runReply({ uid: 7, body: 'hi', signature: 'short' }, d);
    await runForward({ uid: 7, to: 'bob@x.com', body: 'hi', signature: 'short' }, d);
    const texts = [...(await Promise.all(d.appended.map((r) => simpleParser(r)))), ...d.sent].map((m) => m.text.trimEnd());
    expect(texts).toHaveLength(4);
    for (const t of texts) expect(t.endsWith('-- Short')).toBe(true);
  });
  it('forward keeps the original attachments as well', async () => {
    const d = cmdDeps();
    await runForward({ uid: 7, to: 'bob@x.com', body: 'fyi', markdown: true }, d);
    expect(d.sent[0].attachments.map((a) => a.filename)).toEqual(['logo.png', 'orig.txt']);
  });
});
