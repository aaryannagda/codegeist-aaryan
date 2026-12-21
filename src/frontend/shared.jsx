import React from 'react';
import { Box, Button, Inline, Link, Lozenge, Stack, Text, xcss } from '@forge/react';

export const VERDICT = {
  conflict: { label: 'Conflict', appearance: 'removed' },
  possible: { label: 'Check', appearance: 'moved' },
  aligned: { label: 'Aligned', appearance: 'success' },
  related: { label: 'Related', appearance: 'default' },
};

export const STATUS = {
  active: { label: 'Active', appearance: 'success' },
  proposed: { label: 'Proposed', appearance: 'new' },
  superseded: { label: 'Superseded', appearance: 'default' },
  deprecated: { label: 'Deprecated', appearance: 'removed' },
};

export function VerdictLozenge({ verdict }) {
  const v = VERDICT[verdict] || VERDICT.related;
  return (
    <Lozenge appearance={v.appearance} isBold={verdict === 'conflict'}>
      {v.label}
    </Lozenge>
  );
}

export function StatusLozenge({ status }) {
  const s = STATUS[status] || STATUS.active;
  return <Lozenge appearance={s.appearance}>{s.label}</Lozenge>;
}

const cardStyles = {
  conflict: xcss({ padding: 'space.150', borderRadius: 'border.radius.200', borderWidth: 'border.width', borderStyle: 'solid', borderColor: 'color.border.danger', backgroundColor: 'color.background.danger' }),
  possible: xcss({ padding: 'space.150', borderRadius: 'border.radius.200', borderWidth: 'border.width', borderStyle: 'solid', borderColor: 'color.border.warning', backgroundColor: 'color.background.warning' }),
  neutral: xcss({ padding: 'space.150', borderRadius: 'border.radius.200', borderWidth: 'border.width', borderStyle: 'solid', borderColor: 'color.border' }),
};

export const tileStyle = xcss({
  padding: 'space.200',
  borderRadius: 'border.radius.200',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderColor: 'color.border',
});

export const quoteStyle = xcss({
  padding: 'space.100',
  borderRadius: 'border.radius',
  backgroundColor: 'color.background.neutral',
});

export function cardStyle(verdict, acknowledged) {
  if (acknowledged) return cardStyles.neutral;
  return cardStyles[verdict] || cardStyles.neutral;
}

export function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function timeAgo(iso) {
  if (!iso) return '';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export function sourceLabel(source) {
  switch (source?.type) {
    case 'confluence':
      return source.pageTitle ? `Confluence: ${source.pageTitle}` : 'Confluence';
    case 'jira':
      return source.issueKey ? `Jira ${source.issueKey}` : 'Jira';
    case 'rovo':
      return 'Recorded via Rovo';
    case 'sample':
      return 'Sample data';
    default:
      return 'Recorded in Precedent';
  }
}

/** One finding with its decision, evidence and (optionally) actions. */
export function FindingCard({ finding, people, actions, compact }) {
  const d = finding.decision || {};
  const ack = finding.acknowledged;
  const meta = [d.decidedAt ? `Decided ${formatDate(d.decidedAt)}` : null, d.owner || null].filter(Boolean).join(' · ');
  const who = people && (people.owners?.length || people.contributors?.length)
    ? [...(people.owners || []), ...(people.contributors || [])].slice(0, 3).map((p) => p.name).filter(Boolean).join(', ')
    : '';
  return (
    <Box xcss={cardStyle(finding.verdict, ack)}>
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <VerdictLozenge verdict={finding.verdict} />
          <Text weight="bold">{finding.decisionId}</Text>
          {d.status && d.status !== 'active' ? <StatusLozenge status={d.status} /> : null}
          {finding.reviewDue ? <Lozenge appearance="moved">Review due</Lozenge> : null}
          {finding.signal?.matchQuality === 'ai' ? <Lozenge appearance="new">AI second opinion</Lozenge> : null}
          {ack ? <Lozenge appearance="default">Marked intentional</Lozenge> : null}
        </Inline>
        <Text weight="medium">{finding.decisionTitle}</Text>
        <Text>{finding.explanation}</Text>
        {!compact && finding.snippet ? (
          <Box xcss={quoteStyle}>
            <Text size="small" color="color.text.subtle">{finding.snippet}</Text>
          </Box>
        ) : null}
        {!compact && (d.rejected || []).length && finding.verdict !== 'related' ? (
          <Text size="small" color="color.text.subtle">
            Chosen: {d.chosen || '—'} · Rejected: {d.rejected.map((r) => r.option).join(', ')}
          </Text>
        ) : null}
        {!compact && (meta || d.source?.url) ? (
          <Inline space="space.100" shouldWrap>
            {meta ? <Text size="small" color="color.text.subtlest">{meta}</Text> : null}
            {d.source?.url ? (
              <Link href={d.source.url} openNewTab>
                {sourceLabel(d.source)}
              </Link>
            ) : (
              <Text size="small" color="color.text.subtlest">{sourceLabel(d.source)}</Text>
            )}
          </Inline>
        ) : null}
        {who ? <Text size="small">Ask: {who}</Text> : null}
        {ack?.note ? <Text size="small" color="color.text.subtle">Note: {ack.note}</Text> : null}
        {actions ? <Inline space="space.100" shouldWrap>{actions}</Inline> : null}
      </Stack>
    </Box>
  );
}

export function SmallButton(props) {
  return <Button spacing="compact" {...props} />;
}
