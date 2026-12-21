import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Button, Heading, Inline, Label, SectionMessage, Spinner, Stack, Text, Textfield } from '@forge/react';
import { invoke } from '@forge/bridge';

function Settings() {
  const [state, setState] = useState(null);
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  const load = async () => {
    const s = await invoke('getConnection');
    setState(s);
    setUrl(s.url || '');
  };
  useEffect(() => {
    load();
  }, []);

  const save = async () => {
    setBusy(true);
    setMessage(null);
    const res = await invoke('saveConnection', { url, key });
    setBusy(false);
    if (res.ok) {
      setKey('');
      setMessage({ appearance: 'success', text: 'Connected. Pull requests in this workspace are now checked against your decisions.' });
      await load();
    } else setMessage({ appearance: 'error', text: res.problem });
  };

  const remove = async () => {
    setBusy(true);
    await invoke('removeConnection');
    setBusy(false);
    setMessage({ appearance: 'information', text: 'Disconnected. The merge check now passes without asking Precedent.' });
    await load();
  };

  if (!state) return <Spinner label="Loading" />;
  return (
    <Stack space="space.200">
      <Heading size="medium">Precedent decision checks</Heading>
      <Text>
        Precedent checks each pull request against the decisions your team recorded in Jira: a PR that adds a library the team rejected, or removes one it chose, fails the
        “Precedent decision check” and gets one comment explaining the decision.
      </Text>
      <Text>
        In Jira, open the Decision Ledger, go to Import &amp; settings, and under Pull request checks (Bitbucket) choose Create key. Paste the address and key here. Then, in
        each repository, add the check under Repository settings &gt; Workflow &gt; Custom merge checks.
      </Text>
      {message ? (
        <SectionMessage appearance={message.appearance}>
          <Text>{message.text}</Text>
        </SectionMessage>
      ) : null}
      {state.configured ? (
        <SectionMessage appearance="success" title="Connected">
          <Text>Connected to {state.url}</Text>
        </SectionMessage>
      ) : null}
      <Stack space="space.050">
        <Label labelFor="precedent-url">Precedent address</Label>
        <Textfield id="precedent-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://….hello.atlassian-dev.net/…" />
      </Stack>
      <Stack space="space.050">
        <Label labelFor="precedent-key">Key</Label>
        <Textfield id="precedent-key" type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={state.configured ? 'Saved (paste a new key to replace it)' : 'prc_…'} />
      </Stack>
      <Inline space="space.100">
        <Button appearance="primary" isDisabled={busy || !url || !key} onClick={save}>
          {state.configured ? 'Replace connection' : 'Connect'}
        </Button>
        {state.configured ? (
          <Button appearance="subtle" isDisabled={busy} onClick={remove}>
            Disconnect
          </Button>
        ) : null}
      </Inline>
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <Settings />
  </React.StrictMode>
);
