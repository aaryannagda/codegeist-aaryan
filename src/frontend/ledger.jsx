import React, { useEffect, useMemo, useState } from 'react';
import ForgeReconciler, {
  BarChart,
  Box,
  Button,
  ButtonGroup,
  DynamicTable,
  EmptyState,
  Heading,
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
  Select,
  Spinner,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Tag,
  TagGroup,
  Text,
  TextArea,
  Textfield,
  Toggle,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { FindingCard, SmallButton, StatusLozenge, VerdictLozenge, formatDate, sourceLabel, tileStyle, timeAgo } from './shared.jsx';

const STATUS_OPTIONS = [
  { label: 'All statuses', value: 'all' },
  { label: 'Active', value: 'active' },
  { label: 'Proposed', value: 'proposed' },
  { label: 'Superseded', value: 'superseded' },
  { label: 'Deprecated', value: 'deprecated' },
];

const SENSITIVITY_OPTIONS = [
  { label: 'Strict: only clear conflicts', value: 'strict' },
  { label: 'Balanced (recommended)', value: 'balanced' },
  { label: 'Eager: flag anything that might reopen a decision', value: 'eager' },
];

function StatTile({ label, value, hint }) {
  return (
    <Box xcss={tileStyle}>
      <Stack space="space.050">
        <Text size="small" color="color.text.subtle">{label}</Text>
        <Heading size="large">{String(value)}</Heading>
        {hint ? <Text size="small" color="color.text.subtlest">{hint}</Text> : null}
      </Stack>
    </Box>
  );
}

// Activity entries store pages as "page:<id>"; show them as a page, with the title that follows.
const targetLabel = (target) => (String(target || '').startsWith('page:') ? 'Confluence page' : target);

function activityText(a) {
  switch (a.type) {
    case 'conflict-found':
      return `${targetLabel(a.target)} conflicts with ${(a.decisions || []).join(', ')}${a.title ? ` (“${a.title}”)` : ''}`;
    case 'acknowledged':
      return `${targetLabel(a.target)}: conflict with ${a.decisionId} marked intentional${a.note ? ` (“${a.note}”)` : ''}`;
    case 'decision-created':
      return `${a.decisionId} recorded: ${a.title}${a.via && a.via !== 'manual' ? ` (via ${a.via})` : ''}`;
    case 'decision-imported':
      return `${a.decisionId} imported from ${a.via || 'source'}: ${a.title}`;
    case 'decision-updated':
      return `${a.decisionId} updated`;
    case 'decision-superseded':
      return `${a.decisionId} superseded by ${a.replacement}`;
    case 'backlog-scanned':
      return `Scanned ${a.count} open issues, ${a.conflicts} in conflict`;
    case 'samples-loaded':
      return `Loaded ${a.count} sample decisions`;
    default:
      return a.type;
  }
}

// ---------------------------------------------------------------- decision form

function DecisionForm({ initial, onSubmit, onCancel, submitLabel }) {
  const [statement, setStatement] = useState(initial?.summary || '');
  const [title, setTitle] = useState(initial?.title || '');
  const [chosen, setChosen] = useState(initial?.chosen || '');
  const [rejected, setRejected] = useState((initial?.rejected || []).map((r) => (r.reason ? `${r.option} - ${r.reason}` : r.option)).join('\n'));
  const [rationale, setRationale] = useState(initial?.rationale || '');
  const [tags, setTags] = useState((initial?.tags || []).join(', '));
  const [reviewBy, setReviewBy] = useState(initial?.reviewBy || '');
  const [status, setStatus] = useState(STATUS_OPTIONS.find((o) => o.value === (initial?.status || 'active')));
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState([]);

  const submit = async () => {
    setBusy(true);
    const res = await onSubmit({ statement, summary: statement, title, chosen, rejected, rationale, tags, reviewBy: reviewBy || undefined, status: status?.value });
    setBusy(false);
    if (res && !res.ok) setProblems(res.problems || ['Could not save']);
  };

  return (
    <>
      <ModalBody>
        <Stack space="space.150">
          <Stack space="space.050">
            <Label labelFor="f-statement">The decision, in one sentence</Label>
            <TextArea id="f-statement" value={statement} onChange={(e) => setStatement(e.target.value)} placeholder="Use Kafka instead of RabbitMQ for service events because analytics needs 7-day replay" />
            <Text size="small" color="color.text.subtlest">Leave the fields below empty and Precedent will fill them in from this sentence.</Text>
          </Stack>
          <Inline space="space.150" grow="fill">
            <Stack space="space.050" grow="fill">
              <Label labelFor="f-title">Title</Label>
              <Textfield id="f-title" value={title} onChange={(e) => setTitle(e.target.value)} />
            </Stack>
            <Stack space="space.050" grow="fill">
              <Label labelFor="f-chosen">Chosen option</Label>
              <Textfield id="f-chosen" value={chosen} onChange={(e) => setChosen(e.target.value)} placeholder="Kafka" />
            </Stack>
          </Inline>
          <Stack space="space.050">
            <Label labelFor="f-rejected">Rejected options, one per line: “Option - reason”</Label>
            <TextArea id="f-rejected" value={rejected} onChange={(e) => setRejected(e.target.value)} placeholder={'RabbitMQ - no replay\nDirect HTTP calls - cascading failures'} />
          </Stack>
          <Stack space="space.050">
            <Label labelFor="f-rationale">Rationale</Label>
            <Textfield id="f-rationale" value={rationale} onChange={(e) => setRationale(e.target.value)} />
          </Stack>
          <Inline space="space.150" grow="fill">
            <Stack space="space.050" grow="fill">
              <Label labelFor="f-tags">Tags (comma separated)</Label>
              <Textfield id="f-tags" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="events, messaging" />
            </Stack>
            <Stack space="space.050" grow="fill">
              <Label labelFor="f-review">Review by (YYYY-MM-DD)</Label>
              <Textfield id="f-review" value={reviewBy} onChange={(e) => setReviewBy(e.target.value)} placeholder="2027-06-30" />
            </Stack>
            <Stack space="space.050" grow="fill">
              <Label labelFor="f-status">Status</Label>
              <Select inputId="f-status" options={STATUS_OPTIONS.slice(1)} value={status} onChange={setStatus} />
            </Stack>
          </Inline>
          {problems.length ? (
            <SectionMessage appearance="error">
              <Text>{problems.join(' ')}</Text>
            </SectionMessage>
          ) : null}
        </Stack>
      </ModalBody>
      <ModalFooter>
        <Button appearance="subtle" onClick={onCancel}>
          Cancel
        </Button>
        <Button appearance="primary" isDisabled={busy || (!statement.trim() && !chosen.trim())} onClick={submit}>
          {submitLabel}
        </Button>
      </ModalFooter>
    </>
  );
}

// ---------------------------------------------------------------- decision detail

function DecisionDetail({ id, onClose, onChanged, openDecision }) {
  const [detail, setDetail] = useState(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = async () => setDetail(await invoke('getDecisionDetail', { id }));
  useEffect(() => {
    setDetail(null);
    setEditing(false);
    load();
  }, [id]);

  const act = async (fn) => {
    setBusy(true);
    await fn();
    await load();
    await onChanged();
    setBusy(false);
  };

  if (!detail) {
    return (
      <Modal onClose={onClose} width="large">
        <ModalBody>
          <Spinner label="Loading decision" />
        </ModalBody>
      </Modal>
    );
  }
  if (detail.error) {
    return (
      <Modal onClose={onClose}>
        <ModalBody>
          <Text>{detail.error}</Text>
        </ModalBody>
      </Modal>
    );
  }
  const d = detail.decision;
  const people = detail.people ? [...(detail.people.owners || []), ...(detail.people.contributors || [])] : [];

  if (editing) {
    return (
      <Modal onClose={onClose} width="large">
        <ModalHeader>
          <ModalTitle>Edit {d.id}</ModalTitle>
        </ModalHeader>
        <DecisionForm
          initial={d}
          submitLabel="Save changes"
          onCancel={() => setEditing(false)}
          onSubmit={async (patch) => {
            const res = await invoke('updateDecision', { id: d.id, patch });
            if (res?.ok) {
              setEditing(false);
              await load();
              await onChanged();
            }
            return res;
          }}
        />
      </Modal>
    );
  }

  return (
    <Modal onClose={onClose} width="large">
      <ModalHeader>
        <ModalTitle>
          {d.id}: {d.title}
        </ModalTitle>
      </ModalHeader>
      <ModalBody>
        <Stack space="space.200">
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <StatusLozenge status={d.status} />
            {d.decidedAt ? <Text size="small" color="color.text.subtle">Decided {formatDate(d.decidedAt)}</Text> : null}
            {d.owner ? <Text size="small" color="color.text.subtle">· {d.owner}</Text> : null}
            {d.reviewBy ? (
              <Lozenge appearance={new Date(d.reviewBy) < new Date() ? 'moved' : 'default'}>Review by {formatDate(d.reviewBy)}</Lozenge>
            ) : null}
          </Inline>

          {d.status === 'superseded' && detail.successor ? (
            <SectionMessage appearance="information" title={`Superseded by ${detail.successor.id}`}>
              <Inline space="space.100" alignBlock="center">
                <Text>{detail.successor.title}</Text>
                <SmallButton appearance="link" onClick={() => openDecision(detail.successor.id)}>
                  Open
                </SmallButton>
              </Inline>
            </SectionMessage>
          ) : null}
          {d.proposedToSupersede ? (
            <SectionMessage appearance="discovery" title={`Proposed replacement for ${d.proposedToSupersede}`}>
              <Text>Accepting it marks {d.proposedToSupersede} as superseded. Open issues that conflicted with the old decision will be re-checked against the new one.</Text>
            </SectionMessage>
          ) : null}

          {d.summary ? <Text>{d.summary}</Text> : null}

          <Stack space="space.075">
            <Text weight="bold">Chosen</Text>
            <Text>{d.chosen || '—'}{d.rationale ? `, because ${d.rationale}` : ''}</Text>
          </Stack>

          {(d.rejected || []).length ? (
            <Stack space="space.075">
              <Text weight="bold">Rejected</Text>
              {d.rejected.map((r) => (
                <Inline space="space.100" key={r.option} alignBlock="start">
                  <Lozenge appearance="removed">{r.option}</Lozenge>
                  <Text>{r.reason || 'No reason recorded'}</Text>
                </Inline>
              ))}
            </Stack>
          ) : null}

          <Inline space="space.200" shouldWrap>
            {(d.tags || []).length ? (
              <TagGroup>
                {d.tags.map((t) => (
                  <Tag key={t} text={t} />
                ))}
              </TagGroup>
            ) : null}
            {d.source?.url ? (
              <Link href={d.source.url} openNewTab>
                {sourceLabel(d.source)}
              </Link>
            ) : (
              <Text size="small" color="color.text.subtlest">{sourceLabel(d.source)}</Text>
            )}
          </Inline>

          {people.length ? (
            <Stack space="space.050">
              <Text weight="bold">Who to ask</Text>
              <Text>{people.map((p) => p.name).filter(Boolean).join(', ')}</Text>
              <Text size="small" color="color.text.subtlest">Owners and contributors of the source page, from Teamwork Graph.</Text>
            </Stack>
          ) : null}

          {detail.lineage?.length ? (
            <Stack space="space.050">
              <Text weight="bold">History</Text>
              {detail.lineage.map((l) => (
                <Inline space="space.100" key={l.id} alignBlock="center">
                  <SmallButton appearance="link" onClick={() => openDecision(l.id)}>
                    {l.id}
                  </SmallButton>
                  <Text>{l.title}</Text>
                  <StatusLozenge status={l.status} />
                </Inline>
              ))}
            </Stack>
          ) : null}

          <Stack space="space.075">
            <Text weight="bold">Work that touches this decision</Text>
            {detail.related.length ? (
              detail.related.slice(0, 12).map((r) => (
                <Inline space="space.100" key={`${r.kind}:${r.id}`} alignBlock="center" shouldWrap>
                  <VerdictLozenge verdict={r.verdict} />
                  {r.url ? (
                    <Link href={r.url} openNewTab>
                      {r.kind === 'issue' ? r.id : 'Page'}
                    </Link>
                  ) : (
                    <Text>{r.id}</Text>
                  )}
                  <Text>{r.title}</Text>
                  {r.acknowledged ? <Lozenge>Intentional</Lozenge> : null}
                </Inline>
              ))
            ) : (
              <Text color="color.text.subtlest">No checked issues or pages reference this decision yet.</Text>
            )}
          </Stack>
        </Stack>
      </ModalBody>
      <ModalFooter>
        <ButtonGroup>
          {d.status === 'proposed' ? (
            <Button appearance="primary" isDisabled={busy} onClick={() => act(() => invoke('acceptProposal', { id: d.id }))}>
              Accept decision
            </Button>
          ) : null}
          {d.status === 'active' ? (
            <Button isDisabled={busy} onClick={() => act(() => invoke('updateDecision', { id: d.id, patch: { status: 'deprecated' } }))}>
              Deprecate
            </Button>
          ) : null}
          {d.status === 'deprecated' || d.status === 'superseded' ? (
            <Button isDisabled={busy} onClick={() => act(() => invoke('updateDecision', { id: d.id, patch: { status: 'active' } }))}>
              Reactivate
            </Button>
          ) : null}
          <Button isDisabled={busy} onClick={() => setEditing(true)}>
            Edit
          </Button>
          <Button
            appearance="subtle"
            isDisabled={busy}
            onClick={async () => {
              setBusy(true);
              await invoke('deleteDecision', { id: d.id });
              await onChanged();
              onClose();
            }}
          >
            Delete
          </Button>
          <Button appearance="subtle" onClick={onClose}>
            Close
          </Button>
        </ButtonGroup>
      </ModalFooter>
    </Modal>
  );
}

// ---------------------------------------------------------------- tabs

function ConflictsTab({ data, reload, openDecision }) {
  const [scan, setScan] = useState(null);
  const [busy, setBusy] = useState(false);
  const chartData = data.decisions
    .filter((d) => d.usage.conflicts)
    .sort((a, b) => b.usage.conflicts - a.usage.conflicts)
    .slice(0, 8)
    .map((d) => ({ decision: d.id, conflicts: d.usage.conflicts }));
  const open = data.conflicts.filter((c) => !c.done);

  return (
    <Stack space="space.250">
      <Inline space="space.150" alignBlock="center" spread="space-between">
        <Text color="color.text.subtle">
          Issues and pages whose content contradicts an active decision. New and edited issues are checked automatically.
        </Text>
        <Button
          isDisabled={busy}
          onClick={async () => {
            setBusy(true);
            setScan(await invoke('scanBacklog', {}));
            await reload();
            setBusy(false);
          }}
        >
          {busy ? 'Scanning…' : 'Scan open issues'}
        </Button>
      </Inline>
      {scan ? (
        <SectionMessage appearance={scan.conflicts ? 'warning' : 'success'}>
          <Text>
            Checked {scan.scanned} open issues: {scan.conflicts ? `${scan.conflicts} contradict a decision.` : 'none contradict a decision.'}
          </Text>
        </SectionMessage>
      ) : null}

      {open.length ? (
        <DynamicTable
          head={{
            cells: [
              { key: 'item', content: 'Work item' },
              { key: 'decision', content: 'Decision' },
              { key: 'why', content: 'Why it was flagged' },
            ],
          }}
          rows={open.map((c) => ({
            key: `${c.kind}:${c.id}`,
            cells: [
              {
                key: 'item',
                content: (
                  <Stack space="space.050">
                    {c.url ? (
                      <Link href={c.url} openNewTab>
                        {c.kind === 'issue' ? c.id : 'Confluence page'}
                      </Link>
                    ) : (
                      <Text>{c.id}</Text>
                    )}
                    <Text size="small">{c.title}</Text>
                  </Stack>
                ),
              },
              {
                key: 'decision',
                content: (
                  <Stack space="space.050">
                    {c.findings.map((f) => (
                      <Inline space="space.075" key={f.decisionId} alignBlock="center">
                        <VerdictLozenge verdict={f.verdict} />
                        <SmallButton appearance="link" onClick={() => openDecision(f.decisionId)}>
                          {f.decisionId}
                        </SmallButton>
                      </Inline>
                    ))}
                  </Stack>
                ),
              },
              { key: 'why', content: <Text size="small">{c.findings[0]?.explanation}</Text> },
            ],
          }))}
          rowsPerPage={10}
        />
      ) : (
        <EmptyState header="No open conflicts" description="Nothing in the work Precedent has checked contradicts your active decisions. Try “Scan open issues”, or create an issue that adopts a rejected option." />
      )}

      {chartData.length >= 2 ? <BarChart data={chartData} xAccessor="decision" yAccessor="conflicts" title="Open conflicts by decision" /> : null}

      <Stack space="space.100">
        <Heading size="small">Recent activity</Heading>
        {data.activity.length ? (
          data.activity.slice(0, 12).map((a, i) => (
            <Text size="small" key={`${a.at}-${i}`}>{`${timeAgo(a.at)} · ${activityText(a)}`}</Text>
          ))
        ) : (
          <Text color="color.text.subtlest">Nothing yet.</Text>
        )}
      </Stack>
    </Stack>
  );
}

function DecisionsTab({ data, openDecision, onCreate }) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState(STATUS_OPTIONS[0]);
  const rows = useMemo(() => {
    const q = query.toLowerCase().trim();
    return data.decisions.filter((d) => {
      if (status.value !== 'all' && d.status !== status.value) return false;
      if (!q) return true;
      return [d.id, d.title, d.chosen, ...(d.tags || []), ...(d.rejected || []).map((r) => r.option)].join(' ').toLowerCase().includes(q);
    });
  }, [data.decisions, query, status]);

  return (
    <Stack space="space.200">
      <Inline space="space.150" alignBlock="end" spread="space-between">
        <Inline space="space.150" alignBlock="end">
          <Stack space="space.050">
            <Label labelFor="q">Search</Label>
            <Textfield id="q" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Kafka, auth, mobile…" />
          </Stack>
          <Stack space="space.050">
            <Label labelFor="status">Status</Label>
            <Select inputId="status" options={STATUS_OPTIONS} value={status} onChange={setStatus} />
          </Stack>
        </Inline>
        <Button appearance="primary" onClick={onCreate}>
          Record a decision
        </Button>
      </Inline>
      <DynamicTable
        head={{
          cells: [
            { key: 'id', content: 'ID', isSortable: true },
            { key: 'title', content: 'Decision' },
            { key: 'chosen', content: 'Chosen' },
            { key: 'rejected', content: 'Rejected' },
            { key: 'status', content: 'Status' },
            { key: 'usage', content: 'Open conflicts' },
          ],
        }}
        rows={rows.map((d) => ({
          key: d.id,
          cells: [
            { key: 'id', content: <SmallButton appearance="link" onClick={() => openDecision(d.id)}>{d.id}</SmallButton> },
            {
              key: 'title',
              content: (
                <Stack space="space.025">
                  <Text>{d.title}</Text>
                  <Text size="small" color="color.text.subtlest">{sourceLabel(d.source)}</Text>
                </Stack>
              ),
            },
            { key: 'chosen', content: <Text>{d.chosen || '—'}</Text> },
            { key: 'rejected', content: <Text size="small">{(d.rejected || []).map((r) => r.option).join(', ') || '—'}</Text> },
            {
              key: 'status',
              content: (
                <Inline space="space.050" shouldWrap>
                  <StatusLozenge status={d.status} />
                  {d.reviewBy && d.status === 'active' && new Date(d.reviewBy) < new Date() ? <Lozenge appearance="moved">Review due</Lozenge> : null}
                </Inline>
              ),
            },
            { key: 'usage', content: d.usage.conflicts ? <Lozenge appearance="removed">{String(d.usage.conflicts)}</Lozenge> : <Text color="color.text.subtlest">0</Text> },
          ],
        }))}
        rowsPerPage={15}
        emptyView={<Text>No decisions match.</Text>}
      />
    </Stack>
  );
}

function TryTab({ samples }) {
  const [text, setText] = useState('');
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = async (t) => {
    const value = t ?? text;
    if (t !== undefined) setText(t);
    setBusy(true);
    setResult(await invoke('checkText', { text: value }));
    setBusy(false);
  };
  return (
    <Stack space="space.200">
      <Text color="color.text.subtle">
        Paste a plan, an RFC paragraph or an issue description. This is the same check that runs on every Jira issue, that Rovo uses, and that coding agents call over MCP.
      </Text>
      <TextArea value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Let's move the partner API to GraphQL so partners can query shipment events flexibly." />
      <Inline space="space.100" shouldWrap alignBlock="center">
        <Button appearance="primary" isDisabled={busy || !text.trim()} onClick={() => run()}>
          {busy ? 'Checking…' : 'Check'}
        </Button>
        <Text size="small" color="color.text.subtlest">Or try:</Text>
        {(samples || []).slice(0, 4).map((s) => (
          <SmallButton key={s.summary} appearance="subtle" onClick={() => run(`${s.summary}. ${s.description}`)}>
            {s.summary}
          </SmallButton>
        ))}
      </Inline>
      {result ? (
        result.findings.length ? (
          <Stack space="space.150">
            {result.findings.map((f) => (
              <FindingCard key={f.decisionId} finding={f} />
            ))}
          </Stack>
        ) : (
          <SectionMessage appearance="success" title="No recorded decision covers this">
            <Text>Nothing in the ledger conflicts with or relates to this text.</Text>
          </SectionMessage>
        )
      ) : null}
    </Stack>
  );
}

function SetupTab({ data, reload }) {
  const s = data.settings;
  const [autoComment, setAutoComment] = useState(s.autoComment);
  const [checkPages, setCheckPages] = useState(s.checkPages);
  const [sensitivity, setSensitivity] = useState(SENSITIVITY_OPTIONS.find((o) => o.value === s.sensitivity) || SENSITIVITY_OPTIONS[1]);
  const [labels, setLabels] = useState((s.scanLabels || []).join(', '));
  const [saved, setSaved] = useState(false);
  const [imp, setImp] = useState(null);
  const [busy, setBusy] = useState('');

  return (
    <Stack space="space.300">
      <Stack space="space.150">
        <Heading size="small">Import decisions from Confluence</Heading>
        <Text color="color.text.subtle">
          Precedent reads ADR pages (Status / Considered options / Decision), Atlassian's Decision template, and /decision items in any page. Pages are also picked up automatically when they are created or edited.
        </Text>
        <Inline space="space.100">
          <Button
            appearance="primary"
            isDisabled={Boolean(busy)}
            onClick={async () => {
              setBusy('import');
              setImp(await invoke('importConfluence', {}));
              await reload();
              setBusy('');
            }}
          >
            {busy === 'import' ? 'Importing…' : 'Import from Confluence'}
          </Button>
          <Button
            isDisabled={Boolean(busy)}
            onClick={async () => {
              setBusy('samples');
              const res = await invoke('loadSamples', {});
              setImp({ samples: res.created });
              await reload();
              setBusy('');
            }}
          >
            Load sample decisions
          </Button>
        </Inline>
        {imp?.error ? (
          <SectionMessage appearance="warning">
            <Text>{imp.error}</Text>
          </SectionMessage>
        ) : null}
        {imp && imp.samples !== undefined ? (
          <SectionMessage appearance="success">
            <Text>{imp.samples ? `Added ${imp.samples} sample decisions.` : 'Sample decisions are already loaded.'}</Text>
          </SectionMessage>
        ) : null}
        {imp && imp.pagesScanned !== undefined ? (
          <SectionMessage appearance="success">
            <Text>
              Scanned {imp.pagesScanned} pages: {imp.created} new and {imp.updated} updated decisions from {imp.pagesWithDecisions} pages.
            </Text>
          </SectionMessage>
        ) : null}
      </Stack>

      <Stack space="space.150">
        <Heading size="small">Settings</Heading>
        <Inline space="space.100" alignBlock="center">
          <Toggle id="auto-comment" isChecked={autoComment} onChange={() => setAutoComment(!autoComment)} />
          <Label labelFor="auto-comment">Comment on issues when a new conflict is found</Label>
        </Inline>
        <Inline space="space.100" alignBlock="center">
          <Toggle id="check-pages" isChecked={checkPages} onChange={() => setCheckPages(!checkPages)} />
          <Label labelFor="check-pages">Check Confluence pages (design docs, RFCs) against decisions</Label>
        </Inline>
        <Stack space="space.050">
          <Label labelFor="sensitivity">Sensitivity</Label>
          <Select inputId="sensitivity" options={SENSITIVITY_OPTIONS} value={sensitivity} onChange={setSensitivity} />
        </Stack>
        <Stack space="space.050">
          <Label labelFor="labels">Confluence labels that mark decision pages</Label>
          <Textfield id="labels" value={labels} onChange={(e) => setLabels(e.target.value)} />
        </Stack>
        <Inline space="space.100" alignBlock="center">
          <Button
            onClick={async () => {
              await invoke('saveSettings', { autoComment, checkPages, sensitivity: sensitivity.value, scanLabels: labels });
              setSaved(true);
              await reload();
            }}
          >
            Save settings
          </Button>
          {saved ? <Text color="color.text.success">Saved</Text> : null}
        </Inline>
      </Stack>

      <Stack space="space.100">
        <Heading size="small">Use your decisions from coding agents (MCP)</Heading>
        <Text color="color.text.subtle">
          Precedent exposes search-decisions, get-decision, check-against-decisions, record-decision and list-conflicts as MCP tools. After an admin enables external tools for this app (Atlassian Administration → Apps → Connected apps), add it to Claude Code, Cursor or any MCP client:
        </Text>
        <Box xcss={tileStyle}>
          <Text>{`claude mcp add --transport http precedent https://mcp.atlassian.com/forge/${data.appId || '<app-id>'}`}</Text>
        </Box>
        <Text size="small" color="color.text.subtlest">The agent then asks Precedent before it starts work that adopts, replaces or removes a technology.</Text>
      </Stack>
    </Stack>
  );
}

// ---------------------------------------------------------------- app

function App() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  const [creating, setCreating] = useState(false);
  const [tab, setTab] = useState(0);
  const [busy, setBusy] = useState(false);

  const reload = async () => {
    try {
      setData(await invoke('getLedger', {}));
    } catch (e) {
      setError(e.message || String(e));
    }
  };
  useEffect(() => {
    reload();
  }, []);

  if (error) return <SectionMessage appearance="error" title="Could not load the ledger"><Text>{error}</Text></SectionMessage>;
  if (!data) return <Spinner size="large" label="Loading decisions" />;

  const { stats } = data;

  return (
    <Stack space="space.300">
      <Text color="color.text.subtle">What your team decided, what it rejected and why, and the work that disagrees.</Text>

      {data.confluence?.connected === false ? (
        <SectionMessage appearance="warning" title="Precedent can't reach Confluence on this site">
          <Text>
            It is probably installed in Jira only, so it can't import ADRs and /decision items or check Confluence pages. A site admin can add it: open the
            installation link again, choose this site and tick Confluence under "Select any additional Atlassian apps". The ledger is shared, so nothing here is
            lost.
          </Text>
        </SectionMessage>
      ) : null}

      {stats.total === 0 ? (
        <EmptyState
          header="Your team's decisions, where the work happens"
          description="Precedent checks Jira issues, Confluence pages, Rovo conversations and coding agents against the decisions you already made. Start by importing ADRs and /decision items from Confluence, or load a sample ledger to try it."
          primaryAction={
            <Button
              appearance="primary"
              isDisabled={busy}
              onClick={async () => {
                setBusy(true);
                await invoke('loadSamples', {});
                await reload();
                setBusy(false);
              }}
            >
              {busy ? 'Loading…' : 'Load sample decisions'}
            </Button>
          }
          secondaryAction={
            <Button
              isDisabled={busy}
              onClick={async () => {
                setBusy(true);
                await invoke('importConfluence', {});
                await reload();
                setBusy(false);
              }}
            >
              Import from Confluence
            </Button>
          }
        />
      ) : (
        <Inline space="space.200" shouldWrap>
          <StatTile label="Active decisions" value={stats.active} hint={`${stats.superseded} superseded`} />
          <StatTile label="Open conflicts" value={stats.openConflicts} hint={`${stats.checked} items checked`} />
          <StatTile label="Awaiting review" value={stats.proposed} hint="proposed decisions" />
          <StatTile label="Past review date" value={stats.reviewDue} hint="time to revisit" />
        </Inline>
      )}

      {stats.total > 0 ? (
        <Tabs id="ledger-tabs" selected={tab} onChange={setTab}>
          <TabList>
            <Tab>Conflicts</Tab>
            <Tab>Decisions</Tab>
            <Tab>Try it</Tab>
            <Tab>Import & settings</Tab>
          </TabList>
          <TabPanel>
            <Box padding="space.200">
              <ConflictsTab data={data} reload={reload} openDecision={setSelected} />
            </Box>
          </TabPanel>
          <TabPanel>
            <Box padding="space.200">
              <DecisionsTab data={data} openDecision={setSelected} onCreate={() => setCreating(true)} />
            </Box>
          </TabPanel>
          <TabPanel>
            <Box padding="space.200">
              <TryTab samples={data.sampleProposals} />
            </Box>
          </TabPanel>
          <TabPanel>
            <Box padding="space.200">
              <SetupTab data={data} reload={reload} />
            </Box>
          </TabPanel>
        </Tabs>
      ) : null}

      <ModalTransition>
        {selected ? <DecisionDetail id={selected} onClose={() => setSelected(null)} onChanged={reload} openDecision={setSelected} /> : null}
      </ModalTransition>
      <ModalTransition>
        {creating ? (
          <Modal onClose={() => setCreating(false)} width="large">
            <ModalHeader>
              <ModalTitle>Record a decision</ModalTitle>
            </ModalHeader>
            <DecisionForm
              submitLabel="Record decision"
              onCancel={() => setCreating(false)}
              onSubmit={async (input) => {
                const res = await invoke('createDecision', input);
                if (res?.ok) {
                  setCreating(false);
                  await reload();
                  setSelected(res.decision.id);
                }
                return res;
              }}
            />
          </Modal>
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
