import { describe, it, expect, vi } from 'vitest';
import { deleteMessage, DRAFTS, TRASH, ALL_MAIL } from '../src/writer.js';
import { runDraftDelete, runDraftSend } from '../src/commands/draft.js';
import { runDelete } from '../src/commands/organize.js';
import { formatDraft } from '../src/lib/format.js';

/**
 * A stateful fake with Gmail's real delete semantics: expunging outside Trash only drops that
 * mailbox's label (the message stays in All Mail), while expunging in Trash destroys it.
 */
function gmail(boxes, { stuck = false, moveFails = false, deleteResult = true, searchFails = false } = {}) {
  const state = Object.fromEntries([DRAFTS, TRASH, ALL_MAIL, 'INBOX'].map((b) => [b, new Set(boxes[b] || [])]));
  let open, next = 900;
  return {
    state, expunged: [], loggedOut: false,
    connect: async () => {},
    async logout() { this.loggedOut = true; },
    mailboxOpen: async (m) => { open = m; },
    async *fetch(uid) { if (state[open].has(uid)) yield { source: Buffer.from('raw') }; },
    search: async ({ uid }) => (searchFails ? false : [...state[open]].filter((u) => u === Number(uid))),
    async messageMove(uid, to) {
      if (moveFails) return false;
      if (!state[open].delete(uid)) return { uidMap: new Map() };
      state[to].add(++next);
      return { uidMap: new Map([[uid, next]]) };
    },
    async messageDelete(uid) {
      this.expunged.push([open, uid]);
      if (!stuck && deleteResult && state[open].delete(uid) && open !== TRASH) state[ALL_MAIL].add(++next);
      return deleteResult;
    },
  };
}

function deps(client, sendMail = vi.fn(async () => ({ messageId: '<m>', accepted: ['a@x.com'] }))) {
  return {
    resolveProfile: () => ({ legacy: true, imap: {}, allowlistEnforce: true, sendLog: { enabled: true }, sendLogPath: '/s' }),
    resolveCredentials: () => ({ user: 'me@example.com', appPassword: 'pw' }),
    createImapClient: () => client,
    loadAllowlist: () => ({ recipients: [{ email: 'a@x.com' }] }),
    parseMessage: async () => ({ subject: 'S', to: { value: [{ address: 'a@x.com' }] } }),
    createTransport: () => ({ sendMail }),
    appendLog: vi.fn(), now: () => 'now', warn: vi.fn(), sendMail,
  };
}

describe('deleteMessage', () => {
  it.each(['INBOX', DRAFTS, ALL_MAIL])('really destroys a message from %s, expunging only its own uid in Trash', async (mailbox) => {
    const c = gmail({ [mailbox]: [7], [TRASH]: [7] });
    expect(await deleteMessage(c, { uid: '7', mailbox })).toEqual({ uid: 7, mailbox, action: 'deleted' });
    expect(c.expunged).toEqual([[TRASH, 901]]);
    expect([...c.state[mailbox], ...c.state[ALL_MAIL]]).toEqual([]);
    expect([...c.state[TRASH]]).toEqual([7]);
  });

  it('expunges directly when the message is already in Trash', async () => {
    const c = gmail({ [TRASH]: [7] });
    await deleteMessage(c, { uid: 7, mailbox: TRASH });
    expect(c.state[TRASH].size).toBe(0);
  });

  it.each(['INBOX', TRASH])('a uid that is not in %s is an input error, not a success', async (mailbox) => {
    const c = gmail({});
    await expect(deleteMessage(c, { uid: 7, mailbox })).rejects.toMatchObject({ exitCode: 2 });
    expect(c.expunged).toEqual([]);
  });

  it.each([
    ['the server says OK but keeps it', { stuck: true }],
    ['the expunge is rejected', { deleteResult: false }],
  ])('fails and says it is in Trash when %s', async (_n, o) => {
    await expect(deleteMessage(gmail({ INBOX: [7] }, o), { uid: 7, mailbox: 'INBOX' }))
      .rejects.toMatchObject({ exitCode: 1, message: expect.stringMatching(/not permanently deleted.*uid 901 in \[Gmail\]\/Trash/) });
  });

  it('does not claim success, or failure to delete, when the check itself fails', async () => {
    await expect(deleteMessage(gmail({ INBOX: [7] }, { searchFails: true }), { uid: 7, mailbox: 'INBOX' }))
      .rejects.toMatchObject({ exitCode: 1, message: expect.stringMatching(/could not confirm/i) });
  });

  it.each(['messageDelete', 'search'])('still gives the Trash uid when the connection drops during %s', async (op) => {
    const c = gmail({ INBOX: [7] });
    c[op] = async () => { throw new Error('Connection not available'); };
    await expect(deleteMessage(c, { uid: 7, mailbox: 'INBOX' }))
      .rejects.toMatchObject({ exitCode: 1, message: expect.stringMatching(/could not confirm.*uid 901 in \[Gmail\]\/Trash.*Connection not available/i) });
  });

  it('fails without expunging when the move is rejected', async () => {
    const c = gmail({ INBOX: [7] }, { moveFails: true });
    await expect(deleteMessage(c, { uid: 7, mailbox: 'INBOX' })).rejects.toMatchObject({ exitCode: 1 });
    expect(c.expunged).toEqual([]);
  });
});

describe('commands', () => {
  it('delete --permanent leaves nothing in All Mail', async () => {
    const c = gmail({ INBOX: [7] });
    await runDelete({ uid: '7', permanent: true, mailbox: 'INBOX' }, deps(c));
    expect(c.state[ALL_MAIL].size).toBe(0);
  });

  it('draft delete fails when the draft is not there', async () => {
    await expect(runDraftDelete({ uid: '7' }, deps(gmail({})))).rejects.toMatchObject({ exitCode: 2 });
  });

  it('draft send removes the draft and reports it', async () => {
    const c = gmail({ [DRAFTS]: [7] }), d = deps(c);
    expect(await runDraftSend({ uid: '7' }, d)).toMatchObject({ action: 'draft-sent', draftDeleted: true });
    expect(c.state[DRAFTS].size + c.state[TRASH].size).toBe(0);
    expect(d.warn).not.toHaveBeenCalled();
  });

  it.each([
    ['cannot be moved', (c) => { c.messageMove = async () => false; }],
    ['was re-saved under a new uid', (c) => { c.messageMove = async () => ({ uidMap: new Map() }); }],
    ['connection drops', (c) => { c.messageMove = c.logout = async () => { throw new Error('Connection not available'); }; }],
  ])('draft send still succeeds, logs, and warns when the draft %s', async (_n, breakIt) => {
    const c = gmail({ [DRAFTS]: [7] }), d = deps(c);
    breakIt(c);
    const r = await runDraftSend({ uid: '7' }, d);
    expect(r).toMatchObject({ action: 'draft-sent', messageId: '<m>', draftDeleted: false });
    expect(d.sendMail).toHaveBeenCalledOnce();
    expect(d.appendLog).toHaveBeenCalledOnce();
    expect(d.warn).toHaveBeenCalledWith(expect.stringMatching(/was sent.*do not send it again/is));
    expect(formatDraft(r)).toMatch(/draft not deleted/);
  });
});
