// Precedent for Bitbucket: a merge check that asks your Precedent decision ledger (on Jira) about
// each pull request, and a workspace settings page to connect the two.

import api, { fetch, route } from '@forge/api';
import { kvs } from '@forge/kvs';
import Resolver from '@forge/resolver';
import { isWebTriggerUrl, runMergeCheck } from './logic.js';

const CONNECTION = 'precedent-connection';

async function ok(res, what) {
  if (!res.ok) {
    const err = new Error(`${what} failed: ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res;
}

const bitbucket = {
  getPullRequest: async (ws, repo, id) => (await ok(await api.asApp().requestBitbucket(route`/2.0/repositories/${ws}/${repo}/pullrequests/${id}`), 'read pull request')).json(),
  getDiff: async (ws, repo, id) => (await ok(await api.asApp().requestBitbucket(route`/2.0/repositories/${ws}/${repo}/pullrequests/${id}/diff`), 'read diff')).text(),
  postComment: async (markdown, { ws, repo, prId }) =>
    ok(
      await api.asApp().requestBitbucket(route`/2.0/repositories/${ws}/${repo}/pullrequests/${prId}/comments`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: { raw: markdown } }),
      }),
      'comment'
    ),
};

async function askPrecedent(cfg, body) {
  if (!isWebTriggerUrl(cfg.url)) throw new Error('The Precedent address is not a Forge web trigger URL');
  const res = await fetch(cfg.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-precedent-key': cfg.key },
    body: JSON.stringify(body),
  });
  await ok(res, 'Precedent');
  return res.json();
}

/** bitbucket:mergeCheck handler. */
export async function mergeCheck(event) {
  return runMergeCheck(event, {
    config: () => kvs.getSecret(CONNECTION),
    ...bitbucket,
    askPrecedent,
    getState: (k) => kvs.get(k),
    setState: (k, v) => kvs.set(k, v),
  });
}

// ---------------------------------------------------------------- settings page

const resolver = new Resolver();

resolver.define('getConnection', async () => {
  const cfg = await kvs.getSecret(CONNECTION);
  return { configured: Boolean(cfg?.url && cfg?.key), url: cfg?.url || '' };
});

resolver.define('saveConnection', async (req) => {
  const url = String(req.payload?.url || '').trim();
  const key = String(req.payload?.key || '').trim();
  if (!isWebTriggerUrl(url)) return { ok: false, problem: 'Paste the address from Precedent (Decision Ledger > Import & settings > Pull request checks). It starts with https:// and ends in hello.atlassian-dev.net/…' };
  if (!/^prc_[\w-]{20,}$/.test(key)) return { ok: false, problem: 'Paste the key from the same place. It starts with prc_.' };
  try {
    const res = await askPrecedent({ url, key }, { ping: true });
    if (!res?.ok) return { ok: false, problem: 'Precedent did not accept the key.' };
  } catch (e) {
    return { ok: false, problem: `Could not reach Precedent with that address and key (${e.message}).` };
  }
  await kvs.setSecret(CONNECTION, { url, key, connectedAt: new Date().toISOString() });
  return { ok: true };
});

resolver.define('removeConnection', async () => {
  await kvs.deleteSecret(CONNECTION);
  return { ok: true };
});

export const handler = resolver.getDefinitions();
