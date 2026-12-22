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
  UserPicker,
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
    case 'confluence-imported':
      return `Imported ${a.count} Confluence pages: ${a.created} new and ${a.updated} updated decisions`;
    case 'past-fix-found':
      return `${a.target} looks like a bug fixed before (${(a.matches || []).join(', ')})`;
    case 'related-work-found':
      return `${targetLabel(a.target)} overlaps work elsewhere${a.title ? ` (“${a.title}”)` : ''}`;
    case 'review-task-created':
      return `${a.target} opened to review ${a.decisionId}${a.title ? ` (“${a.title}”)` : ''}`;
    case 'pr-checked':
      return `Pull request ${a.title ? `“${a.title}”` : a.target} checked${a.conflicts ? `: contradicts ${(a.decisions || []).slice(0, a.conflicts).join(', ')}` : ', no conflicts'}`;
    case 'pr-check-key-created':
      return 'A pull request check key was created';
    case 'pr-check-key-revoked':
      return 'The pull request check key was revoked';
    case 'graph-connected':
      return 'Connected to the Teamwork Graph';
    case 'graph-disconnected':
      return 'Disconnected from the Teamwork Graph';
    case 'graph-synced':
      return `Sent ${a.count} decisions to the Teamwork Graph`;
    default:
      return a.type;
  }
}

// ---------------------------------------------------------------- decision form

const withAka = (option, aliases) => (aliases?.length ? `${option} (aka ${aliases.join(', ')})` : option);
const joinList = (xs) => (xs || []).join(', ');

function DecisionForm({ initial, onSubmit, onCancel, submitLabel }) {
  const [statement, setStatement] = useState(initial?.summary || '');
  const [title, setTitle] = useState(initial?.title || '');
  const [chosen, setChosen] = useState(initial?.chosen || '');
  const [chosenAliases, setChosenAliases] = useState(joinList(initial?.chosenAliases));
  const [rejected, setRejected] = useState(
    (initial?.rejected || []).map((r) => (r.reason ? `${withAka(r.option, r.aliases)} - ${r.reason}` : withAka(r.option, r.aliases))).join('\n')
  );
  const [projects, setProjects] = useState(joinList(initial?.scope?.projectKeys));
  const [components, setComponents] = useState(joinList(initial?.scope?.components));
  const [scopeLabels, setScopeLabels] = useState(joinList(initial?.scope?.labels));
  const [rationale, setRationale] = useState(initial?.rationale || '');
  const [tags, setTags] = useState((initial?.tags || []).join(', '));
  const [reviewBy, setReviewBy] = useState(initial?.reviewBy || '');
  const [owner, setOwner] = useState(initial?.ownerAccountId ? { id: initial.ownerAccountId, name: initial.owner || '' } : null);
  const [status, setStatus] = useState(STATUS_OPTIONS.find((o) => o.value === (initial?.status || 'active')));
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState([]);

  const submit = async () => {
    setBusy(true);
    const res = await onSubmit({
      statement,
      summary: statement,
      title,
      chosen,
      chosenAliases,
      rejected,
      rationale,
      tags,
      reviewBy, // empty clears it
      // a person picked, or taken off again; a team name that came with the decision stays as it is
      ...(owner ? { ownerAccountId: owner.id, owner: owner.name || initial?.owner || undefined } : initial?.ownerAccountId ? { ownerAccountId: '', owner: '' } : {}),
      status: status?.value,
      // empty everywhere = applies to all work
      scope: { projectKeys: projects, components, labels: scopeLabels },
    });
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
            <Stack space="space.050" grow="fill">
              <Label labelFor="f-aka">Also known as</Label>
              <Textfield id="f-aka" value={chosenAliases} onChange={(e) => setChosenAliases(e.target.value)} placeholder="Confluent, event bus" />
            </Stack>
          </Inline>
          <Stack space="space.050">
            <Label labelFor="f-rejected">Rejected options, one per line: “Option - reason”, or “Option (aka Other name) - reason”</Label>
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
              <UserPicker
                label="Owner (gets the review task)"
                name="f-owner"
                placeholder="Pick a person"
                defaultValue={initial?.ownerAccountId || undefined}
                onChange={(u) => setOwner(u && u.id ? { id: u.id, name: u.name } : null)}
              />
            </Stack>
            <Stack space="space.050" grow="fill">
              <Label labelFor="f-status">Status</Label>
              <Select inputId="f-status" options={STATUS_OPTIONS.slice(1)} value={status} onChange={setStatus} />
            </Stack>
          </Inline>
          <Stack space="space.050">
            <Text weight="medium">Applies to</Text>
            <Text size="small" color="color.text.subtlest">Leave all three empty to apply the decision to all Jira work. Otherwise it applies only to issues in these projects, with these components or with these labels.</Text>
            <Inline space="space.150" grow="fill">
              <Stack space="space.050" grow="fill">
                <Label labelFor="f-projects">Project keys</Label>
                <Textfield id="f-projects" value={projects} onChange={(e) => setProjects(e.target.value)} placeholder="MOB, DRV" />
              </Stack>
              <Stack space="space.050" grow="fill">
                <Label labelFor="f-components">Components</Label>
                <Textfield id="f-components" value={components} onChange={(e) => setComponents(e.target.value)} placeholder="checkout" />
              </Stack>
              <Stack space="space.050" grow="fill">
                <Label labelFor="f-labels">Labels</Label>
                <Textfield id="f-labels" value={scopeLabels} onChange={(e) => setScopeLabels(e.target.value)} placeholder="mobile" />
              </Stack>
            </Inline>
          </Stack>
        </Stack>
      </ModalBody>
      <ModalFooter>
        {/* next to the button: the form is taller than the window */}
        {problems.length ? <Text color="color.text.danger">{problems.join(' ')}</Text> : null}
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

function DecisionDetail({ id, onClose, onChanged, openDecision, canManage = true }) {
  const [detail, setDetail] = useState(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = async () => setDetail(await invoke('getDecisionDetail', { id }));
  useEffect(() => {
    setDetail(null);
    setEditing(false);
    setConfirmDelete(false);
    load();
  }, [id]);

  const [confirmDelete, setConfirmDelete] = useState(false);
  const [problem, setProblem] = useState('');
  const act = async (fn) => {
    setBusy(true);
    setProblem('');
    const res = await fn();
    if (res && res.ok === false) setProblem((res.problems || ['Not allowed']).join(' '));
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
              <Lozenge appearance={d.review?.state === 'overdue' ? 'moved' : 'default'}>Review by {formatDate(d.reviewBy)}</Lozenge>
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
            {d.chosenAliases?.length ? <Text size="small" color="color.text.subtle">Also known as {d.chosenAliases.join(', ')}</Text> : null}
          </Stack>
          {d.scope ? (
            <Text size="small" color="color.text.subtle">
              Applies to{' '}
              {[
                d.scope.projectKeys?.length ? `projects ${d.scope.projectKeys.join(', ')}` : null,
                d.scope.components?.length ? `components ${d.scope.components.join(', ')}` : null,
                d.scope.labels?.length ? `labels ${d.scope.labels.join(', ')}` : null,
              ]
                .filter(Boolean)
                .join('; ')}
              , not to other work.
            </Text>
          ) : null}

          {(d.rejected || []).length ? (
            <Stack space="space.075">
              <Text weight="bold">Rejected</Text>
              {d.rejected.map((r) => (
                <Inline space="space.100" key={r.option} alignBlock="start">
                  <Lozenge appearance="removed">{r.option}</Lozenge>
                  <Text>
                    {r.reason || 'No reason recorded'}
                    {r.aliases?.length ? ` (also known as ${r.aliases.join(', ')})` : ''}
                  </Text>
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
        {problem ? <Text color="color.text.danger">{problem}</Text> : null}
        {confirmDelete && !problem ? <Text size="small" color="color.text.danger">Deleting removes {d.id} and its reasons for good. To retire a decision and keep its history, deprecate it instead.</Text> : null}
        {!canManage ? <Text size="small" color="color.text.subtlest">Only administrators can change decisions on this site.</Text> : null}
        <ButtonGroup>
          {canManage && d.status === 'proposed' ? (
            <Button appearance="primary" isDisabled={busy} onClick={() => act(() => invoke('acceptProposal', { id: d.id }))}>
              Accept decision
            </Button>
          ) : null}
          {canManage && d.status === 'active' ? (
            <Button isDisabled={busy} onClick={() => act(() => invoke('updateDecision', { id: d.id, patch: { status: 'deprecated' } }))}>
              Deprecate
            </Button>
          ) : null}
          {canManage && (d.status === 'deprecated' || d.status === 'superseded') ? (
            <Button isDisabled={busy} onClick={() => act(() => invoke('updateDecision', { id: d.id, patch: { status: 'active' } }))}>
              Reactivate
            </Button>
          ) : null}
          {canManage ? (
            <Button isDisabled={busy} onClick={() => setEditing(true)}>
              Edit
            </Button>
          ) : null}
          {canManage ? (
            <Button
              appearance={confirmDelete ? 'danger' : 'subtle'}
              isDisabled={busy}
              onClick={async () => {
                if (!confirmDelete) {
                  setConfirmDelete(true);
                  return;
                }
                setBusy(true);
                const res = await invoke('deleteDecision', { id: d.id });
                if (res?.ok === false) {
                  setProblem((res.problems || ['Not allowed']).join(' '));
                  setBusy(false);
                  return;
                }
                await onChanged();
                onClose();
              }}
            >
              {confirmDelete ? `Delete ${d.id}` : 'Delete'}
            </Button>
          ) : null}
          <Button appearance="subtle" onClick={onClose}>
            Close
          </Button>
        </ButtonGroup>
      </ModalFooter>
    </Modal>
  );
}

// ---------------------------------------------------------------- queued jobs

/** Start a queued job and poll its progress every 2 seconds until it finishes. */
function useJob(startName, onDone) {
  const [job, setJob] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!job || job.status === 'done' || job.status === 'failed') return undefined;
    const timer = setTimeout(async () => {
      const res = await invoke('getJob', { jobId: job.id });
      if (res?.job) {
        setJob(res.job);
        if (res.job.status === 'done' && onDone) await onDone(res.job);
      }
    }, 2000);
    return () => clearTimeout(timer);
  }, [job]);
  const start = async (payload = {}) => {
    setError('');
    const res = await invoke(startName, payload);
    if (res?.ok === false) setError((res.problems || ['Could not start']).join(' '));
    else setJob(res.job);
  };
  const running = Boolean(job && (job.status === 'queued' || job.status === 'running'));
  return { job, start, running, error };
}

function JobProgress({ job, noun }) {
  if (!job) return null;
  const of = job.total ? ` / ${job.total}` : '';
  if (job.status === 'failed') {
    return (
      <SectionMessage appearance="error">
        <Text>{`Stopped after ${job.scanned} ${noun}: ${job.error || 'unknown error'}`}</Text>
      </SectionMessage>
    );
  }
  if (job.status !== 'done') {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="small" />
        <Text>{`Scanned ${job.scanned}${of} ${noun}${job.retries ? ` (waited out ${job.retries} rate limit${job.retries > 1 ? 's' : ''})` : ''}…`}</Text>
      </Inline>
    );
  }
  return null;
}

// ---------------------------------------------------------------- tabs

function ConflictsTab({ data, reload, openDecision }) {
  const { job, start, running } = useJob('startBacklogScan', () => reload());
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
        <Button isDisabled={running} onClick={() => start({})}>
          {running ? 'Scanning…' : 'Scan open issues'}
        </Button>
      </Inline>
      <JobProgress job={job} noun="issues" />
      {job?.status === 'done' ? (
        <SectionMessage appearance={job.conflicts ? 'warning' : 'success'}>
          <Text>
            {job.total > job.scanned && job.scanned >= job.max ? `Checked the ${job.scanned} most recently updated of about ${job.total} open issues` : `Checked ${job.scanned} open issues`}: {job.conflicts ? `${job.conflicts} contradict a decision.` : 'none contradict a decision.'}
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

const OUTCOME_TEXT = {
  reverted: 'Fix was reverted',
  rolled_back: 'Fix deployment was rolled back',
  reopened: 'Reopened after the fix',
  regressed: 'Regression traced back',
  possible_revert: 'Possibly rolled back',
  no_revert_detected: 'No revert detected',
};

function itemLink(x) {
  const label = x.kind === 'issue' ? `${x.key}: ${x.title}` : x.title;
  return x.url ? (
    <Link href={x.url} openNewTab>
      {label}
    </Link>
  ) : (
    <Text>{label}</Text>
  );
}

function RepeatsTab() {
  const [rows, setRows] = useState(null);
  useEffect(() => {
    invoke('getRepeatsAndOverlaps', {}).then((res) => setRows(res?.rows || []));
  }, []);
  if (!rows) return <Spinner label="Loading repeats and overlaps" />;
  if (!rows.length) {
    return (
      <EmptyState
        header="No repeats or overlaps yet"
        description="When a new bug looks like one fixed before, or a new epic or plan page overlaps work in another team, it shows up here. Only items you can open are listed."
      />
    );
  }
  return (
    <Stack space="space.150">
      <Text color="color.text.subtle">Bugs that were fixed before, and the same work planned twice. Only rows where you can open both sides are shown.</Text>
      <DynamicTable
        head={{
          cells: [
            { key: 'type', content: 'Kind' },
            { key: 'from', content: 'New work' },
            { key: 'to', content: 'Looks like' },
            { key: 'note', content: '' },
          ],
        }}
        rows={rows.map((r, i) => ({
          key: `${r.type}-${i}`,
          cells: [
            { key: 'type', content: <Lozenge appearance={r.type === 'repeat' ? 'inprogress' : 'new'}>{r.type === 'repeat' ? 'Fixed before' : 'Related work'}</Lozenge> },
            { key: 'from', content: itemLink(r.from) },
            { key: 'to', content: itemLink(r.to) },
            {
              key: 'note',
              content: (
                <Text size="small" color={['reverted', 'rolled_back', 'reopened'].includes(r.outcome) ? 'color.text.danger' : 'color.text.subtle'}>
                  {r.type === 'repeat' ? OUTCOME_TEXT[r.outcome] || 'Open the bug to check the fix' : r.to.status || ''}
                </Text>
              ),
            },
          ],
        }))}
        rowsPerPage={15}
      />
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
                  {d.review?.state === 'overdue' ? <Lozenge appearance="moved">Review due</Lozenge> : null}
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

const GOVERNANCE_OPTIONS = [
  { label: 'Open: anyone can edit the ledger', value: 'open' },
  { label: 'Admins only: others propose, administrators accept', value: 'admins-only' },
];

// ---------------------------------------------------------------- v3 integrations

function IntegrationsSection({ data, reload }) {
  const s = data.settings;
  const models = data.aiModels || [];
  const [info, setInfo] = useState(null);
  const [ai, setAi] = useState(Boolean(s.aiSecondOpinion));
  const [model, setModel] = useState(models.find((m) => m.value === s.aiModel) || models[0] || null);
  const [newKey, setNewKey] = useState(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState(null);
  const load = async () => setInfo(await invoke('getIntegrations', {}));
  useEffect(() => {
    load();
  }, []);
  const run = async (name, fn) => {
    setBusy(name);
    setMsg(null);
    try {
      await fn();
    } finally {
      setBusy('');
      await load();
    }
  };
  if (!info) return <Spinner label="Loading integrations" />;
  const admin = info.isAdmin;
  const usage = info.aiUsage;

  return (
    <Stack space="space.300">
      {msg ? (
        <SectionMessage appearance={msg.appearance}>
          <Text>{msg.text}</Text>
        </SectionMessage>
      ) : null}

      <Stack space="space.100">
        <Heading size="small">Decisions due for review</Heading>
        {info.reviews.length ? (
          <DynamicTable
            head={{ cells: [{ key: 'd', content: 'Decision' }, { key: 'w', content: 'Review by' }, { key: 'o', content: 'Owner' }, { key: 't', content: 'Review task' }] }}
            rows={info.reviews.map((r) => ({
              key: r.id,
              cells: [
                { key: 'd', content: <Text>{`${r.id}: ${r.title}`}</Text> },
                { key: 'w', content: <Lozenge appearance={r.state === 'overdue' ? 'moved' : 'inprogress'}>{`${formatDate(r.reviewBy)} (${r.state === 'overdue' ? `${-r.days} days ago` : r.days === 0 ? 'today' : `in ${r.days} days`})`}</Lozenge> },
                { key: 'o', content: <Text>{r.owner || '-'}</Text> },
                { key: 't', content: <Text>{r.task || (s.reviewTaskProject ? 'opens with the daily run' : '-')}</Text> },
              ],
            }))}
          />
        ) : (
          <Text color="color.text.subtle">Nothing is due for review in the next {s.reviewLeadDays || 14} days.</Text>
        )}
        {s.reviewTaskProject ? (
          <Inline>
            <Button isDisabled={Boolean(busy)} onClick={() => run('reviews', async () => {
              const r = await invoke('runReviewRemindersNow', {});
              setMsg(r.ok === false ? { appearance: 'warning', text: (r.problems || ['Not allowed']).join(' ') } : { appearance: 'success', text: r.created.length ? `Opened ${r.created.join(', ')}.` : 'No new review tasks were needed.' });
            })}>
              {busy === 'reviews' ? 'Opening…' : 'Open review tasks now'}
            </Button>
          </Inline>
        ) : null}
      </Stack>

      <Stack space="space.100">
        <Heading size="small">AI second opinion</Heading>
        <Text color="color.text.subtle">
          Some decisions name no product ("no production deploys on Fridays"), so a ticket that breaks them only shows as related. With this on, Precedent asks an Atlassian-hosted Claude model whether such work goes against the decision. An answer counts only if it quotes the ticket and the decision word for word, and it can only ask for a look (Check decisions), never raise a conflict or post a comment. Forge LLM usage is billed to your site.
        </Text>
        <Inline space="space.100" alignBlock="center">
          <Toggle id="ai-second" isChecked={ai} isDisabled={!admin} onChange={() => setAi(!ai)} />
          <Label labelFor="ai-second">Ask for a second opinion when no option is named</Label>
        </Inline>
        <Stack space="space.050">
          <Label labelFor="ai-model">Model</Label>
          <Select inputId="ai-model" options={models} value={model} isDisabled={!admin} onChange={setModel} />
        </Stack>
        <Inline space="space.100" alignBlock="center">
          <Button isDisabled={!admin || Boolean(busy)} onClick={() => run('ai', async () => {
            const r = await invoke('saveSettings', { aiSecondOpinion: ai, aiModel: model?.value });
            setMsg(r?.ok === false ? { appearance: 'warning', text: (r.problems || ['Not saved']).join(' ') } : { appearance: 'success', text: ai ? 'AI second opinion is on.' : 'AI second opinion is off.' });
            await reload();
          })}>
            Save
          </Button>
          {usage ? <Text size="small" color="color.text.subtlest">{`This month: ${usage.calls} questions, ${usage.inputTokens + usage.outputTokens} tokens`}</Text> : null}
          {!admin ? <Text size="small" color="color.text.subtlest">Only Jira administrators can change this.</Text> : null}
        </Inline>
      </Stack>

      <Stack space="space.100">
        <Heading size="small">Teamwork Graph</Heading>
        {info.graph.connected ? (
          <Text>{`Connected. Decisions are searchable in Rovo${info.graph.lastSync ? `; last sync ${timeAgo(info.graph.lastSync)}${info.graph.lastCount != null ? ` (${info.graph.lastCount} sent)` : ''}` : ''}.`}</Text>
        ) : (
          <Text color="color.text.subtle">
            Not connected. Precedent can write every decision into the Teamwork Graph so Rovo Search and Chat find it. That uses Atlassian's Teamwork Graph connector, which is in early access: once the app's connector is enabled (see the README), a site admin connects "Precedent decisions" under Atlassian Administration → Apps → Connected apps → Precedent → Connections, and Precedent keeps the graph in step with the ledger.
          </Text>
        )}
        {info.graph.connected ? (
          <Inline>
            <Button isDisabled={Boolean(busy)} onClick={() => run('graph', async () => {
              const r = await invoke('syncGraphNow', {});
              setMsg(r.ok === false ? { appearance: 'warning', text: (r.problems || ['Not allowed']).join(' ') } : { appearance: 'success', text: `Sent ${r.sent} decisions to the Teamwork Graph.` });
            })}>
              {busy === 'graph' ? 'Syncing…' : 'Sync all decisions now'}
            </Button>
          </Inline>
        ) : null}
      </Stack>

      <Stack space="space.100">
        <Heading size="small">Pull request checks (Bitbucket)</Heading>
        <Text color="color.text.subtle">
          Install the Precedent for Bitbucket companion app in your workspace, then connect it with the address and key below. Pull requests that add a library your team rejected, or remove one it chose, fail the "Precedent decision check" and get one comment explaining the decision.
        </Text>
        {newKey ? (
          <SectionMessage appearance="warning" title="Copy these now: the key is shown only once">
            <Stack space="space.100">
              <Text weight="medium">Address</Text>
              <Box xcss={tileStyle}>
                <Text>{newKey.url}</Text>
              </Box>
              <Text weight="medium">Key</Text>
              <Box xcss={tileStyle}>
                <Text>{newKey.key}</Text>
              </Box>
              <Text size="small">In Bitbucket: Workspace settings → Forge Apps → Precedent (Forge Apps is collapsed at the bottom of the menu). Paste both and choose Connect. Then, in each repository, add the check under Repository settings → Workflow → Custom merge checks.</Text>
            </Stack>
          </SectionMessage>
        ) : null}
        <Text size="small">{info.prChecks.configured ? `A key is active (created ${formatDate(info.prChecks.createdAt)}).` : 'No key yet.'}</Text>
        <Inline space="space.100">
          <Button appearance="primary" isDisabled={!admin || Boolean(busy)} onClick={() => run('key', async () => {
            const r = await invoke('createPrCheckKey', {});
            if (r.ok === false) setMsg({ appearance: 'warning', text: (r.problems || ['Not allowed']).join(' ') });
            else setNewKey({ url: r.url, key: r.key });
          })}>
            {info.prChecks.configured ? 'Replace key' : 'Create key'}
          </Button>
          {info.prChecks.configured ? (
            <Button appearance="subtle" isDisabled={!admin || Boolean(busy)} onClick={() => run('revoke', async () => {
              await invoke('revokePrCheckKey', {});
              setNewKey(null);
              setMsg({ appearance: 'information', text: 'Key revoked. Pull request checks pass without asking Precedent until you create a new one.' });
            })}>
              Revoke key
            </Button>
          ) : null}
        </Inline>
        {!admin ? <Text size="small" color="color.text.subtlest">Only Jira administrators can create or revoke the key.</Text> : null}
      </Stack>
    </Stack>
  );
}

function SetupTab({ data, reload }) {
  const s = data.settings;
  const canManage = data.permissions?.canManage !== false;
  const [autoComment, setAutoComment] = useState(s.autoComment);
  const [checkPages, setCheckPages] = useState(s.checkPages);
  const [sensitivity, setSensitivity] = useState(SENSITIVITY_OPTIONS.find((o) => o.value === s.sensitivity) || SENSITIVITY_OPTIONS[1]);
  const [labels, setLabels] = useState((s.scanLabels || []).join(', '));
  const [governance, setGovernance] = useState(GOVERNANCE_OPTIONS.find((o) => o.value === s.governanceMode) || GOVERNANCE_OPTIONS[0]);
  const [bugTypes, setBugTypes] = useState(joinList(s.bugTypes));
  const [pastFixDays, setPastFixDays] = useState(String(s.pastFixLookbackDays || 730));
  const [revertComment, setRevertComment] = useState(Boolean(s.revertComment));
  const [relatedTypes, setRelatedTypes] = useState(joinList(s.relatedTypes));
  const [relatedDays, setRelatedDays] = useState(String(s.relatedLookbackDays || 90));
  const [relatedLabels, setRelatedLabels] = useState(joinList(s.relatedPageLabels));
  const [excludedSpaces, setExcludedSpaces] = useState(joinList(s.excludedSpaces));
  const [reviewProject, setReviewProject] = useState(s.reviewTaskProject || '');
  const [reviewType, setReviewType] = useState(s.reviewTaskType || 'Task');
  const [reviewDays, setReviewDays] = useState(String(s.reviewLeadDays || 14));
  const [issueProperty, setIssueProperty] = useState(s.issueProperty !== false);
  const [saved, setSaved] = useState('');
  const [imp, setImp] = useState(null);
  const [busy, setBusy] = useState('');
  const importJob = useJob('startConfluenceImport', () => reload());

  return (
    <Stack space="space.300">
      <Stack space="space.150">
        <Heading size="small">Import decisions from Confluence</Heading>
        <Text color="color.text.subtle">
          Precedent reads ADR pages (Status / Considered options / Decision), Atlassian's Decision template, and /decision items in any page. Pages are also picked up automatically when they are created or edited.
        </Text>
        <Inline space="space.100">
          <Button appearance="primary" isDisabled={Boolean(busy) || importJob.running} onClick={() => importJob.start({})}>
            {importJob.running ? 'Importing…' : 'Import from Confluence'}
          </Button>
          <Button
            isDisabled={Boolean(busy)}
            onClick={async () => {
              setBusy('samples');
              const res = await invoke('loadSamples', {});
              setImp(res.ok === false ? { problem: (res.problems || ['Not allowed']).join(' ') } : { samples: res.created });
              await reload();
              setBusy('');
            }}
          >
            Load sample decisions
          </Button>
        </Inline>
        <JobProgress job={importJob.job} noun="pages" />
        {importJob.error ? (
          <SectionMessage appearance="warning">
            <Text>{importJob.error}</Text>
          </SectionMessage>
        ) : null}
        {importJob.job?.status === 'done' ? (
          <SectionMessage appearance="success">
            <Text>{`Scanned ${importJob.job.scanned} pages: ${importJob.job.created} new and ${importJob.job.updated} updated decisions.`}</Text>
          </SectionMessage>
        ) : null}
        {imp?.problem ? (
          <SectionMessage appearance="warning">
            <Text>{imp.problem}</Text>
          </SectionMessage>
        ) : null}
        {imp && imp.samples !== undefined ? (
          <SectionMessage appearance="success">
            <Text>{imp.samples ? `Added ${imp.samples} sample decisions.` : 'Sample decisions are already loaded.'}</Text>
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
        <Stack space="space.050">
          <Label labelFor="governance">Who can change decisions</Label>
          <Select inputId="governance" options={GOVERNANCE_OPTIONS} value={governance} onChange={setGovernance} />
          <Text size="small" color="color.text.subtlest">Administrators are Jira administrators and project administrators. Only they can change this setting.</Text>
        </Stack>

        <Heading size="xsmall">Fixed before?</Heading>
        <Inline space="space.150" grow="fill">
          <Stack space="space.050" grow="fill">
            <Label labelFor="bug-types">Issue types to check for past fixes</Label>
            <Textfield id="bug-types" value={bugTypes} onChange={(e) => setBugTypes(e.target.value)} placeholder="Bug" />
          </Stack>
          <Stack space="space.050" grow="fill">
            <Label labelFor="fix-days">Look back (days)</Label>
            <Textfield id="fix-days" type="number" value={pastFixDays} onChange={(e) => setPastFixDays(e.target.value)} />
          </Stack>
        </Inline>
        <Inline space="space.100" alignBlock="center">
          <Toggle id="revert-comment" isChecked={revertComment} onChange={() => setRevertComment(!revertComment)} />
          <Label labelFor="revert-comment">Comment on a new bug when a fix for the same bug in the same project was reverted</Label>
        </Inline>

        <Heading size="xsmall">Related work</Heading>
        <Inline space="space.150" grow="fill">
          <Stack space="space.050" grow="fill">
            <Label labelFor="related-types">Issue types checked automatically</Label>
            <Textfield id="related-types" value={relatedTypes} onChange={(e) => setRelatedTypes(e.target.value)} placeholder="Epic, Initiative" />
          </Stack>
          <Stack space="space.050" grow="fill">
            <Label labelFor="related-days">Look back (days)</Label>
            <Textfield id="related-days" type="number" value={relatedDays} onChange={(e) => setRelatedDays(e.target.value)} />
          </Stack>
        </Inline>
        <Inline space="space.150" grow="fill">
          <Stack space="space.050" grow="fill">
            <Label labelFor="related-labels">Confluence labels checked automatically</Label>
            <Textfield id="related-labels" value={relatedLabels} onChange={(e) => setRelatedLabels(e.target.value)} placeholder="plan, rfc, proposal" />
          </Stack>
          <Stack space="space.050" grow="fill">
            <Label labelFor="excluded-spaces">Confluence spaces to leave out (keys)</Label>
            <Textfield id="excluded-spaces" value={excludedSpaces} onChange={(e) => setExcludedSpaces(e.target.value)} placeholder="ARCHIVE, SANDBOX" />
          </Stack>
        </Inline>

        <Heading size="xsmall">Review reminders</Heading>
        <Text size="small" color="color.text.subtlest">
          When a decision's review date is near, Precedent opens one Jira task in this project, assigned to the decision's owner, with what was decided and why. Leave the project empty to turn this off.
        </Text>
        <Inline space="space.150" grow="fill">
          <Stack space="space.050" grow="fill">
            <Label labelFor="review-project">Project key for review tasks</Label>
            <Textfield id="review-project" value={reviewProject} onChange={(e) => setReviewProject(e.target.value)} placeholder="ARCH" />
          </Stack>
          <Stack space="space.050" grow="fill">
            <Label labelFor="review-type">Issue type</Label>
            <Textfield id="review-type" value={reviewType} onChange={(e) => setReviewType(e.target.value)} placeholder="Task" />
          </Stack>
          <Stack space="space.050" grow="fill">
            <Label labelFor="review-days">Open it this many days before</Label>
            <Textfield id="review-days" type="number" value={reviewDays} onChange={(e) => setReviewDays(e.target.value)} />
          </Stack>
        </Inline>

        <Heading size="xsmall">Jira filters and Automation</Heading>
        <Inline space="space.100" alignBlock="center">
          <Toggle id="issue-property" isChecked={issueProperty} onChange={() => setIssueProperty(!issueProperty)} />
          <Label labelFor="issue-property">Save each issue's verdict where JQL and Jira Automation can read it</Label>
        </Inline>
        <Text size="small" color="color.text.subtlest">
          For example: precedentVerdict = conflict, precedentDecisions ~ "DEC-3", precedentChangedAt &gt;= -1d. Ready-made Automation rules are in automation/README.md in the app's repository.
        </Text>

        <Inline space="space.100" alignBlock="center">
          <Button
            isDisabled={!canManage}
            onClick={async () => {
              const patch = {
                autoComment,
                checkPages,
                sensitivity: sensitivity.value,
                scanLabels: labels,
                bugTypes,
                pastFixLookbackDays: Number(pastFixDays),
                revertComment,
                relatedTypes,
                relatedLookbackDays: Number(relatedDays),
                relatedPageLabels: relatedLabels,
                excludedSpaces,
                reviewTaskProject: reviewProject,
                reviewTaskType: reviewType,
                reviewLeadDays: Number(reviewDays),
                issueProperty,
              };
              if (governance.value !== s.governanceMode) patch.governanceMode = governance.value;
              const res = await invoke('saveSettings', patch);
              setSaved(res?.ok === false ? (res.problems || ['Not saved']).join(' ') : 'Saved');
              await reload();
            }}
          >
            Save settings
          </Button>
          {saved ? <Text color={saved === 'Saved' ? 'color.text.success' : 'color.text.danger'}>{saved}</Text> : null}
          {!canManage ? <Text size="small" color="color.text.subtlest">Only administrators can change settings on this site.</Text> : null}
        </Inline>
      </Stack>

      <IntegrationsSection data={data} reload={reload} />

      <Stack space="space.100">
        <Heading size="small">Use your decisions from coding agents (MCP)</Heading>
        <Text color="color.text.subtle">
          Precedent exposes search-decisions, get-decision, check-against-decisions, record-decision, list-conflicts, find-past-fixes and find-related-work as MCP tools. After an admin enables external tools for this app (Atlassian Administration → Apps → Connected apps), add it to Claude Code, Cursor or any MCP client:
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
  const firstImport = useJob('startConfluenceImport', () => reload());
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
        <Stack space="space.150">
          <JobProgress job={firstImport.job} noun="pages" />
          {firstImport.error || firstImport.job?.status === 'done' ? (
            <SectionMessage appearance={firstImport.error ? 'warning' : 'information'}>
              <Text>{firstImport.error || `Looked through ${firstImport.job.scanned} Confluence pages and found no decisions. Add a /decision item to a page, or load the sample decisions to try Precedent.`}</Text>
            </SectionMessage>
          ) : null}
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
              <Button isDisabled={busy || firstImport.running} onClick={() => firstImport.start({})}>
                {firstImport.running ? 'Importing…' : 'Import from Confluence'}
              </Button>
            }
          />
        </Stack>
      ) : (
        <Inline space="space.200" shouldWrap>
          <StatTile label="Active decisions" value={stats.active} hint={`${stats.superseded} superseded`} />
          <StatTile label="Open conflicts" value={stats.openConflicts} hint={`${stats.checked}${stats.checkedMore ? '+' : ''} items checked`} />
          <StatTile label="Awaiting review" value={stats.proposed} hint="proposed decisions" />
          <StatTile label="Past review date" value={stats.reviewDue} hint={stats.reviewSoon ? `${stats.reviewSoon} more due soon` : 'time to revisit'} />
        </Inline>
      )}

      {stats.total > 0 ? (
        <Tabs id="ledger-tabs" selected={tab} onChange={setTab}>
          <TabList>
            <Tab>Conflicts</Tab>
            <Tab>Decisions</Tab>
            <Tab>Try it</Tab>
            <Tab>Repeats & overlaps</Tab>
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
              <RepeatsTab />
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
        {selected ? (
          <DecisionDetail id={selected} onClose={() => setSelected(null)} onChanged={reload} openDecision={setSelected} canManage={data?.permissions?.canManage !== false} />
        ) : null}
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
