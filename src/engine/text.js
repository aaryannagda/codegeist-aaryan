// Text normalisation shared by the matcher, the decision parser and the ADF readers.
// Everything here is deterministic and dependency-free so it can be unit-tested
// outside Forge and explained to a user ("we flagged this because...").

export const STOPWORDS = new Set(
  (
    'a about above after again all also am an and any are as at be been before being below between both but by can could ' +
    'did do does doing down during each few for from further had has have having he her here hers him his how i if in into ' +
    'is it its itself just me more most my no nor not of off on once only or other our ours out over own same she should so ' +
    'some such than that the their theirs them then there these they this those through to too under until up very was we ' +
    'were what when where which while who whom why will with would you your yours us let lets via per etc eg ie may might must ' +
    'shall need needs needed want wants wanted make makes made get gets got going go goes one two three new now currently ' +
    'please team teams able across within without based like also'
  ).split(/\s+/)
);

// Words that describe a *kind* of thing rather than a specific choice. They count
// toward topic similarity but never identify an option on their own
// ("Firebase Auth" is identified by "firebase", not by "auth").
export const GENERIC = new Set(
  (
    'service services api apis server servers db database databases framework frameworks library libraries lib tool tools ' +
    'platform platforms system systems app apps application applications auth authentication login support layer engine sdk ' +
    'cloud data store storage queue queues client clients solution solutions approach option options stack provider providers ' +
    'module modules component components feature features project version versions apache open source hosted managed self ' +
    'cluster clusters instance instances backend frontend web mobile pipeline pipelines tooling infra infrastructure ' +
    'integration integrations account accounts plan plans tier tiers google amazon microsoft hashicorp atlassian ' +
    'red hat ibm oracle meta'
  ).split(/\s+/)
);

// Canonical term -> spelling variants. Applied as whole-phrase replacements, longest first,
// so "react native" becomes "reactnative" before "react" is considered.
export const ALIASES = {
  postgresql: ['postgres', 'psql', 'pgsql', 'postgre sql', 'postgre'],
  mongodb: ['mongo', 'mongo db'],
  kubernetes: ['k8s', 'kube'],
  javascript: ['js'],
  typescript: ['ts'],
  aws: ['amazon web services'],
  gcp: ['google cloud platform', 'google cloud'],
  azure: ['microsoft azure'],
  graphql: ['gql', 'graph ql'],
  elasticsearch: ['elastic search', 'opensearch', 'open search'],
  dynamodb: ['dynamo', 'dynamo db'],
  mysql: ['my sql', 'mariadb'],
  rabbitmq: ['rabbit mq', 'rabbit'],
  kafka: ['apache kafka', 'confluent kafka'],
  nodejs: ['node js', 'node.js'],
  reactnative: ['react native'],
  react: ['reactjs', 'react js', 'react.js'],
  vue: ['vuejs', 'vue js', 'vue.js'],
  nextjs: ['next js', 'next.js'],
  dotnet: ['.net', 'net core', 'asp.net', 'asp net'],
  golang: ['go lang'],
  microservices: ['microservice', 'micro services', 'micro service', 'micro-services'],
  monolith: ['monolithic', 'modular monolith'],
  monorepo: ['mono repo', 'mono-repo', 'monorepository'],
  polyrepo: ['poly repo', 'multi repo', 'multirepo'],
  auth0: ['auth 0'],
  keycloak: ['key cloak', 'red hat sso', 'rh sso', 'rhsso'],
  oauth: ['oauth2', 'oauth 2', 'oauth 2.0'],
  sso: ['single sign on', 'single sign-on'],
  grpc: ['g rpc'],
  bigquery: ['big query'],
  github: ['git hub'],
  gitlab: ['git lab'],
  githubactions: ['github actions', 'gh actions'],
  circleci: ['circle ci'],
  multitenant: ['multi tenant', 'multi-tenant', 'multi tenancy', 'multitenancy', 'multi-tenancy'],
  singletenant: ['single tenant', 'single-tenant', 'single tenancy'],
  serverless: ['faas'],
  lambda: ['aws lambda', 'lambdas'],
  ecs: ['elastic container service', 'fargate'],
  terraform: ['terraform cloud'],
  launchdarkly: ['launch darkly'],
  featureflags: ['feature flags', 'feature flag', 'feature toggles', 'feature toggle'],
  i18n: ['internationalization', 'internationalisation'],
  nosql: ['no sql', 'no-sql'],
  restapi: ['rest apis', 'rest api', 'restful apis', 'restful api', 'restful', 'rest endpoints', 'rest endpoint'],
  websocket: ['websockets', 'web socket', 'web sockets'],
  tailwind: ['tailwindcss', 'tailwind css'],
  jwt: ['json web token', 'json web tokens'],
  sqs: ['simple queue service', 'amazon sqs', 'aws sqs'],
  s3: ['amazon s3', 'aws s3'],
  stripe: ['stripe payments'],
  datadog: ['data dog'],
  newrelic: ['new relic'],
  opentelemetry: ['otel', 'open telemetry'],
  llm: ['large language model', 'large language models', 'llms'],
  openai: ['open ai', 'gpt-4', 'gpt4', 'chatgpt'],
  onprem: ['on-prem', 'on prem', 'on-premise', 'on premise', 'on-premises', 'on premises', 'self-hosted', 'self hosted'],
  saas: ['software as a service'],
  eu: ['european union'],
  gdpr: ['general data protection regulation'],
  ci: ['continuous integration'],
  cd: ['continuous delivery', 'continuous deployment'],
  pr: ['pull request', 'pull requests', 'prs'],
};

const ALIAS_PAIRS = Object.entries(ALIASES)
  .flatMap(([canonical, variants]) => variants.map((v) => [v, canonical]))
  .sort((a, b) => b[0].length - a[0].length);

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const ALIAS_REGEXES = ALIAS_PAIRS.map(([variant, canonical]) => [
  new RegExp(`(^|\\s)${escapeRegex(variant)}(?=\\s|$)`, 'g'),
  canonical,
]);

/** Clause boundary token: sentence ends, commas, semicolons and line breaks become " | ". */
export const BOUNDARY = '|';

/** Lowercase, strip punctuation (keeping things like node.js / c++ / c#), collapse spaces. */
export function basicNormalize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[‘’‛']/g, '') // don't -> dont
    .replace(/[“”"`]/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[.!?;:,]+(?=\s|$)|\n+|[()[\]]/g, ` ${BOUNDARY} `)
    .replace(/[^a-z0-9.+#|\s-]/g, ' ')
    .replace(/(^|\s)[.-]+|[.-]+(?=\s|$)/g, ' ') // stray dots / dashes at word edges
    .replace(/\s+/g, ' ')
    .trim();
}

// Every canonical term and variant with its spaces, dots and dashes taken out, so "Graph-QL",
// "Mongo-DB" and "web-sockets" find the same canonical name as "graphql" or "mongodb".
const COLLAPSED = new Map([
  ...Object.keys(ALIASES).map((c) => [c, c]),
  ...ALIAS_PAIRS.map(([variant, canonical]) => [variant.replace(/[\s.-]+/g, ''), canonical]),
]);

function applyAliases(s) {
  let out = s;
  for (const [re, canonical] of ALIAS_REGEXES) out = out.replace(re, `$1${canonical}`);
  return out;
}

/** basicNormalize + alias canonicalisation. */
export function normalize(text) {
  let s = applyAliases(basicNormalize(text));
  // punctuation-collapsed pass: a dotted or dashed word that is a known name once joined
  s = s.replace(/[a-z0-9]+(?:[.-][a-z0-9]+)+/g, (w) => COLLAPSED.get(w.replace(/[.-]/g, '')) || w);
  // hyphenated words become separate tokens after aliasing (so "multi-tenant" could alias first),
  // then aliases run again for the words that split ("graph-ql" -> "graph ql" -> "graphql")
  return applyAliases(s.replace(/-/g, ' ').replace(/\s+/g, ' ').trim());
}

export function tokenize(text) {
  const n = normalize(text);
  return n ? n.split(' ') : [];
}

/** A small, predictable suffix stripper. Good enough to fold migrate/migrating/migration. */
export function stem(word) {
  let w = word;
  if (w.length <= 3 || /\d/.test(w) || /[.+#]/.test(w)) return w;
  if (w.endsWith('ies') && w.length > 4) w = w.slice(0, -3) + 'y';
  else if (w.endsWith('sses')) w = w.slice(0, -2);
  else if (w.endsWith('s') && !/(ss|us|is)$/.test(w)) w = w.slice(0, -1);
  if (/i[sz]ation$/.test(w) && w.length > 8) w = w.slice(0, -5); // optimization -> optimiz, like optimize
  else if (w.endsWith('ation') && w.length > 7) w = w.slice(0, -4); // migration -> migrat
  else if (w.endsWith('ing') && w.length - 3 >= 3) w = w.slice(0, -3);
  else if (w.endsWith('ed') && w.length - 2 >= 3) w = w.slice(0, -2);
  if (w.endsWith('e') && w.length > 3) w = w.slice(0, -1);
  return w;
}

export function isContentWord(token) {
  return token.length > 1 && token !== BOUNDARY && !STOPWORDS.has(token) && !/^\d+$/.test(token);
}

/** Content stems for similarity scoring. */
export function contentStems(text) {
  return tokenize(text).filter(isContentWord).map(stem);
}

/** Term-frequency map with optional weight. */
export function termFreq(stems, weight = 1, into = new Map()) {
  for (const s of stems) into.set(s, (into.get(s) || 0) + weight);
  return into;
}

export function cosine(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [, v] of a) na += v * v;
  for (const [, v] of b) nb += v * v;
  if (!na || !nb) return 0;
  const [small, large] = a.size < b.size ? [a, b] : [b, a];
  for (const [k, v] of small) {
    const w = large.get(k);
    if (w) dot += v * w;
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** Pull a readable snippet (about +/-70 chars, trimmed to word edges) around the first hit. */
export function snippetAround(original, needles, radius = 70) {
  const text = String(original || '').replace(/\s+/g, ' ');
  const lower = text.toLowerCase();
  let idx = -1;
  let len = 0;
  for (const n of needles) {
    if (!n) continue;
    const re = new RegExp(`(^|[^a-z0-9])(${escapeRegex(n.toLowerCase())})(?=[^a-z0-9]|$)`);
    const m = re.exec(lower);
    if (m && (idx === -1 || m.index < idx)) {
      idx = m.index + m[1].length;
      len = m[2].length;
    }
  }
  if (idx === -1) return text.slice(0, radius * 2).trim() + (text.length > radius * 2 ? '…' : '');
  let start = Math.max(0, idx - radius);
  let end = Math.min(text.length, idx + len + radius);
  if (start > 0) start = text.indexOf(' ', start) + 1 || start;
  if (end < text.length) end = text.lastIndexOf(' ', end) > idx + len ? text.lastIndexOf(' ', end) : end;
  return (start > 0 ? '…' : '') + text.slice(start, end).trim() + (end < text.length ? '…' : '');
}

/** All surface spellings of an option, for snippet search. */
export function surfaceForms(option) {
  const n = normalize(option);
  const forms = new Set([String(option || '').toLowerCase().trim()]);
  for (const tok of n.split(' ')) {
    if (ALIASES[tok]) {
      forms.add(tok);
      ALIASES[tok].forEach((v) => forms.add(v));
    }
  }
  forms.add(n);
  return [...forms].filter(Boolean);
}
