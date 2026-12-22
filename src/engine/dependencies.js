// What a pull request adds to or removes from the stack, read from the dependency manifests in its
// diff (package.json, requirements.txt, go.mod, pom.xml, Gemfile, Dockerfile, ...). The result is
// a few plain sentences ("Adopt MongoDB (adds mongoose to package.json).") that the decision
// matcher reads exactly like an issue description, so a PR is checked by the same rules as work.
//
// Pure: no network. A version bump (the same package removed and re-added) is not a change.

const MANIFESTS = [
  { re: /(^|\/)package\.json$/, kind: 'npm' },
  { re: /(^|\/)composer\.json$/, kind: 'npm' },
  { re: /(^|\/)(requirements[^/]*|constraints[^/]*)\.txt$/, kind: 'pip' },
  { re: /(^|\/)(pyproject\.toml|Pipfile)$/, kind: 'toml' },
  { re: /(^|\/)Cargo\.toml$/, kind: 'toml' },
  { re: /(^|\/)go\.mod$/, kind: 'go' },
  { re: /(^|\/)pom\.xml$/, kind: 'maven' },
  { re: /(^|\/)build\.gradle(\.kts)?$/, kind: 'gradle' },
  { re: /(^|\/)Gemfile$/, kind: 'gem' },
  { re: /(^|\/)pubspec\.yaml$/, kind: 'pub' },
  { re: /\.csproj$/, kind: 'nuget' },
  { re: /(^|\/)(Dockerfile[^/]*|[^/]+\.dockerfile)$/i, kind: 'docker' },
  { re: /(^|\/)(docker-)?compose[^/]*\.ya?ml$/, kind: 'compose' },
  { re: /\.tf$/, kind: 'terraform' },
];

export function manifestKind(path) {
  const m = MANIFESTS.find((x) => x.re.test(String(path || '')));
  return m ? m.kind : null;
}

/**
 * Split a unified diff into files with their added and removed lines.
 * @param {string} diff
 * @returns {{path: string, added: string[], removed: string[]}[]}
 */
export function splitDiff(diff) {
  const files = [];
  let cur = null;
  for (const line of String(diff || '').split(/\r?\n/)) {
    const head = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (head) {
      cur = { path: head[2], added: [], removed: [] };
      files.push(cur);
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('+++ ')) {
      const p = line.slice(4).replace(/^b\//, '');
      if (p !== '/dev/null') cur.path = p;
      continue;
    }
    if (line.startsWith('--- ')) continue;
    if (line.startsWith('+')) cur.added.push(line.slice(1));
    else if (line.startsWith('-')) cur.removed.push(line.slice(1));
  }
  return files;
}

const VERSIONISH = /^(?:[\^~<>=!]*\s*v?\d|\*$|x$|latest$|next$|workspace:|npm:|file:|link:|git\+|git:|github:|https?:|catalog:)/i;
const NPM_NOT_DEPS = new Set([
  'name', 'version', 'description', 'main', 'module', 'types', 'typings', 'license', 'author', 'private', 'type',
  'node', 'npm', 'yarn', 'pnpm', 'packagemanager', 'php', 'homepage', 'repository', 'browser', 'bin', 'engines',
]);
const TOML_NOT_DEPS = new Set(['name', 'version', 'description', 'edition', 'authors', 'license', 'readme', 'python', 'requires-python', 'rust-version', 'homepage', 'repository', 'documentation', 'keywords', 'build-backend', 'requires']);

/** The package a manifest line names, or null. */
export function packageFromLine(kind, line) {
  const s = String(line || '');
  let m;
  switch (kind) {
    case 'npm':
      if ((m = /^\s*"(@?[\w.\-/]+)"\s*:\s*"([^"]*)"\s*,?\s*$/.exec(s)) && VERSIONISH.test(m[2].trim()) && !NPM_NOT_DEPS.has(m[1].toLowerCase()) && !/^ext-/.test(m[1])) return m[1];
      return null;
    case 'pip':
      if (/^\s*(#|-)/.test(s)) return null;
      return (m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(?:[=<>!~]=?|;|#|$)/.exec(s)) ? m[1] : null;
    case 'toml':
      if ((m = /^\s*["']([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*(?:[=<>!~;]|["'])/.exec(s))) return TOML_NOT_DEPS.has(m[1].toLowerCase()) ? null : m[1];
      if ((m = /^\s*([A-Za-z0-9][\w.-]*)\s*=\s*(?:"[^"]*\d[^"]*"|'[^']*\d[^']*'|\{|"\*")/.exec(s))) return TOML_NOT_DEPS.has(m[1].toLowerCase()) ? null : m[1];
      return null;
    case 'go':
      return (m = /^\s*(?:require\s+)?([a-z0-9.\-]+\.[a-z]{2,}\/\S+)\s+v\d/.exec(s)) ? m[1] : null;
    case 'maven':
      return (m = /<artifactId>\s*([^<\s]+)\s*<\/artifactId>/.exec(s)) ? m[1] : null;
    case 'gradle':
      return (m = /\b(?:implementation|api|compile|compileOnly|runtimeOnly|testImplementation|annotationProcessor|kapt)\s*\(?\s*["']([\w.\-]+):([\w.\-]+)/.exec(s)) ? m[2] : null;
    case 'gem':
      return (m = /^\s*gem\s+["']([\w.\-]+)["']/.exec(s)) ? m[1] : null;
    case 'pub':
      return (m = /^ {2}([a-z][a-z0-9_]*):\s*(?:["']?[\^~>=<]*\d|any\b)/.exec(s)) ? m[1] : null;
    case 'nuget':
      return (m = /<PackageReference\s+Include="([^"]+)"/i.exec(s)) ? m[1] : null;
    case 'docker':
      return (m = /^\s*FROM\s+(?:--platform=\S+\s+)?([^\s:@]+)/i.exec(s)) && m[1].toLowerCase() !== 'scratch' ? m[1] : null;
    case 'compose':
      return (m = /^\s*image:\s*["']?([^\s:@"']+)/.exec(s)) ? m[1] : null;
    case 'terraform':
      if ((m = /^\s*provider\s+"([\w-]+)"/.exec(s))) return m[1];
      return (m = /^\s*source\s*=\s*"(?:[\w.\-]+\/)?([\w-]+)\/([\w-]+)"/.exec(s)) ? m[2] : null;
    default:
      return null;
  }
}

/** Every package a manifest line names: a package.json can hold several, or all of them, on one line. */
export function packagesFromLine(kind, line) {
  if (kind !== 'npm') return [packageFromLine(kind, line)].filter(Boolean);
  const pairs = String(line || '').match(/"@?[\w.\-/]+"\s*:\s*"[^"]*"/g) || [];
  return pairs.map((p) => packageFromLine('npm', p)).filter(Boolean);
}

// Well-known packages, images and providers, by the product name a decision would use.
const KNOWN = {
  mongodb: 'MongoDB', mongoose: 'MongoDB', pymongo: 'MongoDB', motor: 'MongoDB', mongoid: 'MongoDB', mongo: 'MongoDB',
  'mongo-driver': 'MongoDB', 'mongodb-driver-sync': 'MongoDB', 'mongodb-driver-reactivestreams': 'MongoDB', 'spring-boot-starter-data-mongodb': 'MongoDB',
  pg: 'PostgreSQL', postgres: 'PostgreSQL', postgresql: 'PostgreSQL', psycopg: 'PostgreSQL', psycopg2: 'PostgreSQL', 'psycopg2-binary': 'PostgreSQL', pgx: 'PostgreSQL', npgsql: 'PostgreSQL',
  mysql: 'MySQL', mysql2: 'MySQL', mysqlclient: 'MySQL', 'mysql-connector-java': 'MySQL', 'mysql-connector-j': 'MySQL', pymysql: 'MySQL',
  redis: 'Redis', ioredis: 'Redis', 'go-redis': 'Redis', jedis: 'Redis', 'redis-py': 'Redis', lettuce: 'Redis',
  kafka: 'Kafka', kafkajs: 'Kafka', 'kafka-python': 'Kafka', 'confluent-kafka': 'Kafka', 'kafka-clients': 'Kafka', sarama: 'Kafka', 'cp-kafka': 'Kafka', 'spring-kafka': 'Kafka',
  rabbitmq: 'RabbitMQ', amqplib: 'RabbitMQ', pika: 'RabbitMQ', 'amqp-client': 'RabbitMQ', bunny: 'RabbitMQ', 'spring-boot-starter-amqp': 'RabbitMQ',
  graphql: 'GraphQL', 'apollo-server': 'GraphQL', '@apollo/server': 'GraphQL', '@apollo/client': 'GraphQL', 'graphql-yoga': 'GraphQL', urql: 'GraphQL',
  graphene: 'GraphQL', 'graphql-java': 'GraphQL', gqlgen: 'GraphQL', 'relay-runtime': 'GraphQL', 'graphql-request': 'GraphQL', strawberry: 'GraphQL', 'strawberry-graphql': 'GraphQL',
  mixpanel: 'Mixpanel', 'mixpanel-browser': 'Mixpanel', 'mixpanel-react-native': 'Mixpanel',
  '@segment/analytics-next': 'Segment', '@segment/analytics-node': 'Segment', 'analytics-node': 'Segment', 'analytics-python': 'Segment',
  posthog: 'PostHog', 'posthog-js': 'PostHog', 'posthog-node': 'PostHog',
  '@amplitude/analytics-browser': 'Amplitude', 'amplitude-js': 'Amplitude',
  'react-ga': 'Google Analytics', 'react-ga4': 'Google Analytics', '@google-analytics/data': 'Google Analytics',
  auth0: 'Auth0', 'auth0-js': 'Auth0', '@auth0/auth0-react': 'Auth0', '@auth0/nextjs-auth0': 'Auth0', '@auth0/auth0-spa-js': 'Auth0',
  'keycloak-js': 'Keycloak', keycloak: 'Keycloak', '@okta/okta-auth-js': 'Okta', '@okta/okta-react': 'Okta',
  firebase: 'Firebase', 'firebase-admin': 'Firebase', '@react-native-firebase/app': 'Firebase',
  'launchdarkly-node-server-sdk': 'LaunchDarkly', '@launchdarkly/node-server-sdk': 'LaunchDarkly', 'launchdarkly-js-client-sdk': 'LaunchDarkly',
  'launchdarkly-react-client-sdk': 'LaunchDarkly', 'launchdarkly-server-sdk': 'LaunchDarkly', launchdarkly: 'LaunchDarkly',
  'unleash-client': 'Unleash', '@unleash/proxy-client-react': 'Unleash', unleash: 'Unleash',
  'react-native': 'React Native', expo: 'Expo', flutter: 'Flutter',
  'dd-trace': 'Datadog', ddtrace: 'Datadog', datadog: 'Datadog', newrelic: 'New Relic', '@sentry/node': 'Sentry', '@sentry/react': 'Sentry', '@sentry/browser': 'Sentry', 'sentry-sdk': 'Sentry',
  '@opentelemetry/api': 'OpenTelemetry', '@opentelemetry/sdk-node': 'OpenTelemetry', 'opentelemetry-api': 'OpenTelemetry',
  elasticsearch: 'Elasticsearch', '@elastic/elasticsearch': 'Elasticsearch', opensearch: 'OpenSearch', '@opensearch-project/opensearch': 'OpenSearch',
  'cassandra-driver': 'Cassandra', cassandra: 'Cassandra', '@aws-sdk/client-dynamodb': 'DynamoDB', '@aws-sdk/lib-dynamodb': 'DynamoDB',
  stripe: 'Stripe', twilio: 'Twilio', prisma: 'Prisma', '@prisma/client': 'Prisma', typeorm: 'TypeORM', sequelize: 'Sequelize',
  'socket.io': 'Socket.IO', 'socket.io-client': 'Socket.IO', '@grpc/grpc-js': 'gRPC', grpcio: 'gRPC',
  aws: 'AWS', 'aws-sdk': 'AWS', google: 'Google Cloud', azurerm: 'Azure', nginx: 'NGINX', traefik: 'Traefik',
};

const GENERIC = new Set([
  'js', 'node', 'nodejs', 'sdk', 'client', 'server', 'browser', 'driver', 'react', 'api', 'core', 'lib', 'python', 'py',
  'go', 'golang', 'java', 'sync', 'async', 'official', 'plugin', 'connector', 'web', 'cli', 'ts', 'typescript', 'binary',
  'cp', 'alpine', 'slim', 'starter', 'spring', 'boot', 'v2', 'v3', 'v4', 'v5', 'library', 'bitnami', 'docker', 'image',
]);

/**
 * The product a package stands for: a known name ("mongoose" -> "MongoDB"), else the package
 * name without its scope and generic parts ("@launchdarkly/node-server-sdk" -> "Launchdarkly").
 */
export function productName(pkg) {
  const raw = String(pkg || '').trim();
  const lower = raw.toLowerCase();
  if (KNOWN[lower]) return KNOWN[lower];
  const last = lower.split('/').pop();
  if (KNOWN[last]) return KNOWN[last];
  const scope = lower.startsWith('@') ? lower.slice(1).split('/')[0] : '';
  const parts = last.split(/[-_.]+/).filter((p) => p && !GENERIC.has(p));
  for (const p of parts) if (KNOWN[p]) return KNOWN[p];
  const word = parts.join(' ') || scope || last;
  if (KNOWN[word.replace(/\s+/g, '')]) return KNOWN[word.replace(/\s+/g, '')];
  return word.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/**
 * Packages a diff adds and removes, grouped by product.
 * @param {string} diff unified diff
 * @returns {{added: {product: string, packages: string[], files: string[]}[], removed: {product: string, packages: string[], files: string[]}[]}}
 */
export function dependencyChanges(diff) {
  const add = new Map();
  const rem = new Map();
  const put = (map, product, pkg, file) => {
    const e = map.get(product) || { product, packages: [], files: [] };
    if (!e.packages.includes(pkg)) e.packages.push(pkg);
    if (!e.files.includes(file)) e.files.push(file);
    map.set(product, e);
  };
  for (const f of splitDiff(diff)) {
    const kind = manifestKind(f.path);
    if (!kind) continue;
    const added = new Set(f.added.flatMap((l) => packagesFromLine(kind, l)));
    const removed = new Set(f.removed.flatMap((l) => packagesFromLine(kind, l)));
    const file = f.path.split('/').pop();
    for (const p of added) if (!removed.has(p)) put(add, productName(p), p, file);
    for (const p of removed) if (!added.has(p)) put(rem, productName(p), p, file);
  }
  // swapping one package for another of the same product (pg -> postgres) changes nothing
  for (const product of [...add.keys()]) {
    if (rem.has(product)) {
      add.delete(product);
      rem.delete(product);
    }
  }
  return { added: [...add.values()], removed: [...rem.values()] };
}

/**
 * Sentences the decision matcher can read, one per product.
 * "Adopt MongoDB (adds mongoose to package.json)." / "Remove PostgreSQL (removes pg from package.json)."
 */
export function dependencySentences(changes) {
  const lines = [];
  for (const a of changes?.added || []) lines.push(`Adopt ${a.product} (adds ${a.packages.join(', ')} to ${a.files.join(', ')}).`);
  for (const r of changes?.removed || []) lines.push(`Remove ${r.product} (removes ${r.packages.join(', ')} from ${r.files.join(', ')}).`);
  return lines;
}
