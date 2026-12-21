// Panel sections that load after the decision check: "Fixed before?" and "Related work".
import React, { useEffect, useState } from 'react';
import { Box, Inline, Link, Lozenge, SectionMessage, Spinner, Stack, Text, xcss } from '@forge/react';
import { invoke } from '@forge/bridge';
import { SmallButton, formatDate } from './shared.jsx';

const itemStyle = xcss({
  padding: 'space.100',
  borderRadius: 'border.radius.200',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderColor: 'color.border',
});

const OUTCOME_APPEARANCE = {
  reverted: 'removed',
  reopened: 'moved',
  regressed: 'moved',
  possible_revert: 'moved',
  no_revert_detected: 'default',
  unknown: 'default',
};

/** Load once on mount (auto) or on a click, with a re-check. */
function useLazy(name, payload, auto) {
  const [state, setState] = useState(auto ? 'loading' : 'idle');
  const [data, setData] = useState(null);
  const load = async (force = false) => {
    setState('loading');
    try {
      setData(await invoke(name, { ...payload, force }));
    } catch (e) {
      setData({ error: e.message || String(e) });
    }
    setState('done');
  };
  useEffect(() => {
    if (auto) load(false);
  }, []);
  return { state, data, load };
}

function PastFix({ m }) {
  const outcome = m.outcome || { state: 'unknown', label: 'Unknown', evidence: [], revertPrs: [] };
  return (
    <Box xcss={itemStyle}>
      <Stack space="space.075">
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Lozenge appearance={m.likely ? 'inprogress' : 'default'}>{m.likely ? 'Likely the same bug' : 'Similar'}</Lozenge>
          {m.url ? (
            <Link href={m.url} openNewTab>
              {m.key}
            </Link>
          ) : (
            <Text weight="bold">{m.key}</Text>
          )}
          <Text>{m.summary}</Text>
        </Inline>
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Lozenge appearance={OUTCOME_APPEARANCE[outcome.state] || 'default'} isBold={outcome.state === 'reverted'}>
            {outcome.label}
          </Lozenge>
          <Text size="small" color="color.text.subtle">
            {[m.resolved ? `Fixed ${formatDate(m.resolved)}` : null, m.fixedBy ? `by ${m.fixedBy}` : null].filter(Boolean).join(' ')}
          </Text>
        </Inline>
        {outcome.evidence?.length ? <Text size="small">{outcome.evidence.join(' · ')}</Text> : null}
        {(outcome.revertPrs || []).filter((p) => p.url).map((p) => (
          <Link key={p.url} href={p.url} openNewTab>
            {p.title}
          </Link>
        ))}
        {m.reasons?.length ? <Text size="small" color="color.text.subtlest">Why: {m.reasons.join('; ')}</Text> : null}
      </Stack>
    </Box>
  );
}

export function PastFixesSection({ issueKey, auto }) {
  const { state, data, load } = useLazy('getPastFixes', { issueKey }, auto);
  if (state === 'idle') {
    return (
      <Inline>
        <SmallButton appearance="subtle" onClick={() => load(false)}>
          Fixed before? Look for past fixes
        </SmallButton>
      </Inline>
    );
  }
  if (state === 'loading') return <Spinner size="small" label="Looking for past fixes" />;
  if (data?.error) return <Text size="small" color="color.text.subtlest">{data.error}</Text>;
  const matches = data?.matches || [];
  return (
    <Stack space="space.100">
      <Inline space="space.100" alignBlock="center" spread="space-between">
        <Text weight="bold">Fixed before?</Text>
        <SmallButton appearance="subtle" onClick={() => load(true)}>
          Search again
        </SmallButton>
      </Inline>
      {data?.openDuplicate ? (
        <SectionMessage appearance="information" title={`Already reported: ${data.openDuplicate.key}`}>
          <Inline space="space.100" shouldWrap>
            {data.openDuplicate.url ? (
              <Link href={data.openDuplicate.url} openNewTab>
                {data.openDuplicate.summary}
              </Link>
            ) : (
              <Text>{data.openDuplicate.summary}</Text>
            )}
            <Text size="small" color="color.text.subtle">({data.openDuplicate.status}, still open)</Text>
          </Inline>
        </SectionMessage>
      ) : null}
      {matches.length ? (
        matches.map((m) => <PastFix key={m.key} m={m} />)
      ) : (
        <Text size="small" color="color.text.subtlest">No resolved bug looks like this one.</Text>
      )}
      {matches.some((m) => m.likely && ['reverted', 'reopened', 'regressed'].includes(m.outcome?.state)) ? (
        <Text size="small">Read how it was fixed, and why that did not hold, before fixing it again.</Text>
      ) : null}
    </Stack>
  );
}
