import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  Inline,
  Label,
  Link,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  TextArea,
  Textfield,
} from '@forge/react';
import { invoke, router } from '@forge/bridge';
import { FindingCard, SmallButton, timeAgo } from './shared.jsx';
import { PastFixesSection, RelatedWorkSection } from './sections.jsx';

function IntentionalForm({ onSave, onCancel, busy }) {
  const [note, setNote] = useState('');
  return (
    <Stack space="space.100">
      <Label labelFor="ack-note">Why is this an intentional exception?</Label>
      <TextArea id="ack-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Only for the internal admin tool, agreed with the platform team" />
      <Inline space="space.100">
        <SmallButton appearance="primary" isDisabled={busy} onClick={() => onSave(note)}>
          Save
        </SmallButton>
        <SmallButton appearance="subtle" onClick={onCancel}>
          Cancel
        </SmallButton>
      </Inline>
    </Stack>
  );
}

function ProposeModal({ finding, issueKey, onClose, onDone }) {
  const [chosen, setChosen] = useState(finding.signal?.kind === 'adopts-rejected' ? finding.signal.option : '');
  const [rationale, setRationale] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const d = finding.decision || {};
  const submit = async () => {
    setBusy(true);
    setError('');
    const res = await invoke('proposeChange', {
      decisionId: finding.decisionId,
      issueKey,
      chosen,
      rationale,
      rejected: d.chosen ? `${d.chosen} - previously chosen in ${finding.decisionId}` : '',
      statement: `Use ${chosen} instead of ${d.chosen || 'the current choice'}${rationale ? ` because ${rationale}` : ''}`,
    });
    setBusy(false);
    if (res?.ok) onDone(res.decision);
    else setError((res?.problems || ['Could not create the proposal']).join(' '));
  };
  return (
    <Modal onClose={onClose}>
      <ModalHeader>
        <ModalTitle>Propose changing {finding.decisionId}</ModalTitle>
      </ModalHeader>
      <ModalBody>
        <Stack space="space.150">
          <Text>{`${finding.decisionId} chose ${d.chosen || 'its current option'} because ${d.rationale || 'of the reasons recorded on the decision'}.`}</Text>
          <Text color="color.text.subtle">
            Your proposal goes to the Decision Ledger as “proposed”, and this issue is marked as an intentional exception while it is discussed.
          </Text>
          <Stack space="space.050">
            <Label labelFor="p-chosen">What should we choose instead?</Label>
            <Textfield id="p-chosen" value={chosen} onChange={(e) => setChosen(e.target.value)} />
          </Stack>
          <Stack space="space.050">
            <Label labelFor="p-why">What changed since the original decision?</Label>
            <TextArea id="p-why" value={rationale} onChange={(e) => setRationale(e.target.value)} placeholder="e.g. On-prem customers moved to SaaS in 2026, so the self-hosting constraint no longer applies" />
          </Stack>
          {error ? <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage> : null}
        </Stack>
      </ModalBody>
      <ModalFooter>
        <Button appearance="subtle" onClick={onClose}>
          Cancel
        </Button>
        <Button appearance="primary" isDisabled={!chosen.trim() || busy} onClick={submit}>
          Submit proposal
        </Button>
      </ModalFooter>
    </Modal>
  );
}

function App() {
  const [view, setView] = useState(null);
  const [error, setError] = useState('');
  const [ackFor, setAckFor] = useState(null);
  const [proposeFor, setProposeFor] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  const load = async (force = false) => {
    try {
      const res = await invoke('getIssueView', { force });
      if (res?.error) setError(res.error);
      else setView(res);
    } catch (e) {
      setError(e.message || String(e));
    }
  };

  useEffect(() => {
    load();
  }, []);

  const openLedger = async () => {
    const path = view?.ledgerPaths?.jira;
    try {
      if (path) await router.navigate(path);
      else await router.navigate({ target: 'module', moduleKey: 'precedent-ledger' });
    } catch (e) {
      setError(`Could not open the Decision Ledger: ${e.message || e}. Open it from Apps → Decision Ledger.`);
    }
  };

  const loadSamples = async () => {
    setBusy(true);
    const res = await invoke('loadSamples');
    await load(true);
    setBusy(false);
    if (res?.ok === false) setError((res.problems || ['Could not load the sample decisions']).join(' '));
    else setNotice(`Loaded ${res?.created ?? 'the'} sample decisions and checked this issue against them.`);
  };

  if (error) return <SectionMessage appearance="error" title="Precedent could not check this issue"><Text>{error}</Text></SectionMessage>;
  if (!view) return <Spinner label="Checking against decisions" />;

  if (view.empty) {
    return (
      <Stack space="space.200">
      <SectionMessage appearance="information" title="No decisions recorded yet">
        <Stack space="space.150">
          <Text>
            Precedent checks this issue against the decisions your team already made. Load the sample decisions to try it now, or open the Decision Ledger to import ADRs and decision pages from Confluence.
          </Text>
          <Inline space="space.100">
            <SmallButton appearance="primary" isDisabled={busy} onClick={loadSamples}>
              {busy ? 'Loading…' : 'Load sample decisions'}
            </SmallButton>
            <SmallButton onClick={openLedger}>Open Decision Ledger</SmallButton>
          </Inline>
        </Stack>
      </SectionMessage>
      <PastFixesSection issueKey={view.issueKey} auto={false} />
      <RelatedWorkSection kind="issue" id={view.issueKey} auto={false} />
      </Stack>
    );
  }

  const { check, prs, people, issueKey, goals = [] } = view;
  const findings = check.findings || [];
  const open = findings.filter((f) => (f.verdict === 'conflict' || f.verdict === 'possible') && !f.acknowledged);
  const acknowledged = findings.filter((f) => f.acknowledged);
  const others = findings.filter((f) => f.verdict === 'aligned' || f.verdict === 'related');

  const recheck = async () => {
    setBusy(true);
    await load(true);
    setBusy(false);
  };

  const saveAck = async (finding, note) => {
    setBusy(true);
    await invoke('acknowledgeFinding', { kind: 'issue', id: issueKey, decisionId: finding.decisionId, note });
    setAckFor(null);
    await load();
    setBusy(false);
  };

  const undoAck = async (finding) => {
    setBusy(true);
    await invoke('unacknowledgeFinding', { kind: 'issue', id: issueKey, decisionId: finding.decisionId });
    await load();
    setBusy(false);
  };

  return (
    <Stack space="space.200">
      {notice ? (
        <SectionMessage appearance="success">
          <Stack space="space.100">
            <Text>{notice}</Text>
            <Inline>
              <SmallButton onClick={openLedger}>Open Decision Ledger</SmallButton>
            </Inline>
          </Stack>
        </SectionMessage>
      ) : null}

      {open.length ? (
        <Stack space="space.150">
          <Text weight="bold">
            {open.some((f) => f.verdict === 'conflict') ? 'This work may contradict a decision your team already made.' : 'Worth checking before you start:'}
          </Text>
          {open.map((f) => (
            <Stack space="space.100" key={f.decisionId}>
              <FindingCard
                finding={f}
                people={people?.[f.decisionId]}
                actions={
                  ackFor === f.decisionId ? null : (
                    <>
                      <SmallButton onClick={() => setAckFor(f.decisionId)}>It's intentional</SmallButton>
                      <SmallButton appearance="subtle" onClick={() => setProposeFor(f)}>
                        Propose a change
                      </SmallButton>
                    </>
                  )
                }
              />
              {ackFor === f.decisionId ? <IntentionalForm busy={busy} onSave={(note) => saveAck(f, note)} onCancel={() => setAckFor(null)} /> : null}
            </Stack>
          ))}
        </Stack>
      ) : (
        <SectionMessage appearance="success" title={acknowledged.length ? 'No open conflicts' : 'No conflicts'}>
          <Text>
            {acknowledged.length
              ? `${acknowledged.length} intentional exception${acknowledged.length > 1 ? 's are' : ' is'} recorded below.`
              : `Nothing in this issue contradicts the ${view.ledgerSize} recorded decisions.`}
          </Text>
        </SectionMessage>
      )}

      {open.length && prs?.items?.length ? (
        <Stack space="space.075">
          <Text weight="bold">Code already linked to this issue</Text>
          {prs.items.map((pr) => (
            <Inline space="space.100" alignBlock="center" key={pr.url || pr.title}>
              <Lozenge appearance={pr.status === 'MERGED' ? 'success' : pr.status === 'DECLINED' ? 'removed' : 'inprogress'}>{pr.status || 'PR'}</Lozenge>
              {pr.url ? <Link href={pr.url} openNewTab>{pr.title || pr.displayId}</Link> : <Text>{pr.title}</Text>}
            </Inline>
          ))}
          <Text size="small" color="color.text.subtlest">From Teamwork Graph. Review these before they merge.</Text>
        </Stack>
      ) : null}

      {open.length && goals.length ? (
        <Stack space="space.075">
          <Text weight="bold">Goals this work serves</Text>
          {goals.map((g) => (
            <Inline space="space.100" alignBlock="center" key={g.id || g.name}>
              {g.state ? <Lozenge appearance={g.atRisk ? 'moved' : 'success'}>{g.state.toLowerCase().replace(/_/g, ' ')}</Lozenge> : null}
              {g.url ? <Link href={g.url} openNewTab>{g.name}</Link> : <Text>{g.name}</Text>}
            </Inline>
          ))}
          <Text size="small" color="color.text.subtlest">
            {goals.some((g) => g.atRisk) ? 'A goal is at risk: settle the conflict early rather than rework it later. ' : ''}From Teamwork Graph.
          </Text>
        </Stack>
      ) : null}

      <PastFixesSection issueKey={issueKey} auto={(view.features?.bugTypes || []).includes(check.issueType)} />
      <RelatedWorkSection kind="issue" id={issueKey} auto={(view.features?.relatedTypes || []).includes(check.issueType)} />

      {acknowledged.length ? (
        <Stack space="space.100">
          <Text weight="bold">Intentional exceptions</Text>
          {acknowledged.map((f) => (
            <FindingCard
              key={f.decisionId}
              finding={f}
              compact
              actions={<SmallButton appearance="subtle" onClick={() => undoAck(f)}>Undo</SmallButton>}
            />
          ))}
        </Stack>
      ) : null}

      {others.length ? (
        <Stack space="space.100">
          <Text weight="bold">Related decisions</Text>
          {others.slice(0, 4).map((f) => (
            <FindingCard key={f.decisionId} finding={f} compact />
          ))}
        </Stack>
      ) : null}

      <Box>
        <Inline space="space.100" alignBlock="center" spread="space-between">
          <Text size="small" color="color.text.subtlest">
            Checked {timeAgo(check.checkedAt)} against {view.ledgerSize} decisions
          </Text>
          <Inline space="space.050">
            <SmallButton appearance="subtle" onClick={openLedger}>
              Ledger
            </SmallButton>
            <SmallButton appearance="subtle" isDisabled={busy} onClick={recheck}>
              Re-check
            </SmallButton>
          </Inline>
        </Inline>
      </Box>

      <ModalTransition>
        {proposeFor ? (
          <ProposeModal
            finding={proposeFor}
            issueKey={issueKey}
            onClose={() => setProposeFor(null)}
            onDone={async (d) => {
              setProposeFor(null);
              setNotice(`${d.id} proposed. It is waiting for review in the Decision Ledger, and this issue is marked as an intentional exception meanwhile.`);
              await load();
            }}
          />
        ) : null}
      </ModalTransition>
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
