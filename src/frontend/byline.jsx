import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Button, Inline, SectionMessage, Spinner, Stack, Text } from '@forge/react';
import { invoke } from '@forge/bridge';
import { FindingCard, SmallButton, StatusLozenge, timeAgo } from './shared.jsx';
import { RelatedWorkSection } from './sections.jsx';

function App() {
  const [view, setView] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [imported, setImported] = useState(null);

  const load = async (force = false) => {
    try {
      const res = await invoke('getPageView', { force });
      if (res?.error) setError(res.error);
      else setView(res);
    } catch (e) {
      setError(e.message || String(e));
    }
  };
  useEffect(() => {
    load();
  }, []);

  if (error) return <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>;
  if (!view) return <Spinner label="Checking this page against decisions" />;

  const findings = view.check?.findings || [];
  const open = findings.filter((f) => (f.verdict === 'conflict' || f.verdict === 'possible') && !f.acknowledged);
  const rest = findings.filter((f) => f.verdict === 'aligned' || f.verdict === 'related').slice(0, 3);

  const importPage = async () => {
    setBusy(true);
    setImported(await invoke('importPage', {}));
    await load(true);
    setBusy(false);
  };

  return (
    <Stack space="space.200">
      {view.own.length ? (
        <Stack space="space.100">
          <Text weight="bold">Decisions recorded from this page</Text>
          {view.own.map((d) => (
            <Stack space="space.025" key={d.id}>
              <Inline space="space.100" alignBlock="center">
                <Text weight="bold">{d.id}</Text>
                <StatusLozenge status={d.status} />
              </Inline>
              <Text>{d.title}</Text>
            </Stack>
          ))}
        </Stack>
      ) : (
        <Inline space="space.100" alignBlock="center" spread="space-between">
          <Text color="color.text.subtle">No decisions recorded from this page yet.</Text>
          <SmallButton isDisabled={busy} onClick={importPage}>
            Find decisions on this page
          </SmallButton>
        </Inline>
      )}
      {imported?.error ? <Text size="small" color="color.text.danger">{imported.error}</Text> : imported && !imported.decisions?.length ? (
        <Text size="small" color="color.text.subtlest">
          None found. Add /decision items, or use headings like Status, Considered options and Decision.
        </Text>
      ) : null}

      {view.ledgerSize === 0 ? null : open.length ? (
        <Stack space="space.150">
          <Text weight="bold">This page may contradict existing decisions</Text>
          {open.map((f) => (
            <FindingCard key={f.decisionId} finding={f} />
          ))}
        </Stack>
      ) : (
        <SectionMessage appearance="success">
          <Text>Consistent with the {view.ledgerSize} decisions in the ledger.</Text>
        </SectionMessage>
      )}

      {rest.length ? (
        <Stack space="space.100">
          <Text weight="bold">Related decisions</Text>
          {rest.map((f) => (
            <FindingCard key={f.decisionId} finding={f} compact />
          ))}
        </Stack>
      ) : null}

      <RelatedWorkSection kind="page" id={view.pageId} auto={(view.labels || []).some((l) => (view.relatedLabels || []).includes(String(l).toLowerCase()))} />

      <Inline space="space.100" alignBlock="center" spread="space-between">
        <Text size="small" color="color.text.subtlest">Checked {timeAgo(view.check?.checkedAt)}</Text>
        <Button spacing="compact" appearance="subtle" isDisabled={busy} onClick={() => load(true)}>
          Re-check
        </Button>
      </Inline>
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
