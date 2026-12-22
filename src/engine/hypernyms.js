// Product categories, so a plan that names a *kind* of thing ("a document database") or a
// sibling product nobody wrote into the ledger ("Amplitude", next to a rejected Mixpanel) can
// still be checked. Category findings can only ask ("possible"), never accuse: the text did
// not name the option the team rejected.
//
// Members are written as normalize() spells them (aliases applied: "mongodb", "launchdarkly").
// Each product sits only in the categories it is mainly used for, so "Redis for caching" is not
// a sibling of a rejected DynamoDB.

import { normalize } from './text.js';

export const CATEGORIES = {
  'document database': {
    phrases: ['document database', 'document databases', 'document store', 'document db', 'document oriented database'],
    members: ['mongodb', 'couchdb', 'couchbase', 'firestore', 'cosmosdb', 'documentdb', 'dynamodb', 'ravendb'],
  },
  'NoSQL database': {
    phrases: ['nosql', 'non relational database', 'wide column store'],
    members: ['mongodb', 'dynamodb', 'cassandra', 'scylladb', 'couchbase', 'couchdb', 'hbase', 'firestore', 'cosmosdb', 'bigtable'],
  },
  'relational database': {
    phrases: ['relational database', 'sql database', 'rdbms'],
    members: ['postgresql', 'mysql', 'mariadb', 'sql server', 'oracle database', 'aurora', 'cockroachdb', 'sqlite', 'yugabytedb', 'planetscale'],
  },
  'key-value store': {
    phrases: ['key value store', 'key value database', 'kv store'],
    members: ['redis', 'memcached', 'etcd', 'valkey', 'consul kv'],
  },
  'cache': {
    phrases: ['in memory cache', 'distributed cache', 'caching layer', 'cache layer'],
    members: ['redis', 'memcached', 'valkey', 'hazelcast', 'varnish'],
  },
  'search engine': {
    phrases: ['search engine', 'full text search', 'search index', 'search cluster'],
    members: ['elasticsearch', 'opensearch', 'solr', 'algolia', 'meilisearch', 'typesense', 'vespa'],
  },
  'graph database': {
    phrases: ['graph database', 'graph db'],
    members: ['neo4j', 'neptune', 'arangodb', 'dgraph', 'janusgraph'],
  },
  'time-series database': {
    phrases: ['time series database', 'tsdb', 'metrics store'],
    members: ['influxdb', 'timescaledb', 'prometheus', 'victoriametrics', 'questdb'],
  },
  'vector database': {
    phrases: ['vector database', 'vector store', 'vector db', 'vector index'],
    members: ['pinecone', 'weaviate', 'qdrant', 'milvus', 'chroma', 'pgvector'],
  },
  'data warehouse': {
    phrases: ['data warehouse', 'lakehouse', 'analytics warehouse'],
    members: ['snowflake', 'bigquery', 'redshift', 'databricks', 'clickhouse', 'synapse'],
  },
  'message broker': {
    phrases: ['message broker', 'message queue', 'message bus', 'event bus', 'event streaming platform', 'pub sub', 'pubsub', 'task queue', 'job queue'],
    members: ['kafka', 'rabbitmq', 'sqs', 'sns', 'activemq', 'pulsar', 'nats', 'kinesis', 'eventbridge', 'azure service bus', 'google pubsub', 'redpanda'],
  },
  'stream processor': {
    phrases: ['stream processing', 'stream processor'],
    members: ['flink', 'spark streaming', 'kafka streams', 'apache beam', 'ksqldb'],
  },
  'workflow engine': {
    phrases: ['workflow engine', 'orchestration engine', 'job scheduler', 'workflow orchestrator'],
    members: ['airflow', 'temporal', 'dagster', 'prefect', 'step functions', 'argo workflows'],
  },
  'identity provider': {
    phrases: ['identity provider', 'auth provider', 'authentication provider', 'login provider', 'sso provider', 'identity platform'],
    members: ['firebase auth', 'auth0', 'okta', 'cognito', 'keycloak', 'azure ad', 'entra id', 'ping identity', 'onelogin', 'fusionauth', 'clerk', 'supabase auth', 'stytch', 'workos', 'authentik'],
  },
  // hosted is a choice of its own: a self-hosted provider (Keycloak) is not in it
  'hosted identity provider': {
    phrases: ['hosted identity provider', 'managed identity provider', 'managed auth', 'hosted auth', 'hosted login', 'identity as a service', 'idaas', 'social login provider'],
    members: ['firebase auth', 'auth0', 'okta', 'cognito', 'azure ad', 'entra id', 'ping identity', 'onelogin', 'clerk', 'supabase auth', 'stytch', 'workos'],
  },
  'product analytics tool': {
    phrases: ['analytics sdk', 'analytics sdks', 'product analytics tool', 'product analytics platform', 'tracking sdk'],
    members: ['mixpanel', 'amplitude', 'segment', 'google analytics', 'heap', 'posthog', 'snowplow', 'pendo', 'fullstory', 'hotjar', 'rudderstack', 'appsflyer'],
  },
  // third-party processors only: a first-party pipeline (Snowplow, RudderStack) is not in it
  'third-party analytics SDK': {
    phrases: ['third party analytics', 'third party analytics sdk', 'third party tracking', 'analytics vendor', 'third party sdk'],
    members: ['mixpanel', 'amplitude', 'segment', 'google analytics', 'heap', 'pendo', 'fullstory', 'hotjar', 'appsflyer'],
  },
  'feature flag service': {
    phrases: ['feature flag service', 'feature flag platform', 'feature flag tool', 'feature management platform', 'flag service'],
    members: ['launchdarkly', 'unleash', 'split', 'flagsmith', 'configcat', 'statsig', 'growthbook', 'optimizely'],
  },
  'API style': {
    phrases: ['rpc framework', 'api protocol'],
    members: ['graphql', 'grpc', 'restapi', 'trpc', 'soap', 'odata', 'json rpc', 'thrift'],
  },
  'API gateway': {
    phrases: ['api gateway', 'api management'],
    members: ['kong', 'apigee', 'tyk', 'aws api gateway', 'azure api management', 'krakend'],
  },
  'service mesh': {
    phrases: ['service mesh'],
    members: ['istio', 'linkerd', 'consul connect', 'kuma'],
  },
  'cross-platform mobile framework': {
    phrases: ['cross platform framework', 'cross platform mobile framework', 'hybrid app framework', 'mobile framework'],
    members: ['reactnative', 'flutter', 'xamarin', 'ionic', 'kotlin multiplatform', 'capacitor', 'cordova', 'maui', 'nativescript'],
  },
  'frontend framework': {
    phrases: ['frontend framework', 'spa framework', 'javascript framework', 'ui framework'],
    members: ['react', 'vue', 'angular', 'svelte', 'solidjs', 'ember', 'nextjs', 'nuxt', 'remix', 'astro'],
  },
  'CSS framework': {
    phrases: ['css framework', 'component library', 'design system library'],
    members: ['tailwind', 'bootstrap', 'material ui', 'chakra ui', 'styled components', 'bulma', 'ant design'],
  },
  'ORM': {
    phrases: ['orm', 'object relational mapper'],
    members: ['prisma', 'typeorm', 'sequelize', 'hibernate', 'sqlalchemy', 'drizzle', 'entity framework'],
  },
  'APM vendor': {
    phrases: ['apm tool', 'apm vendor', 'apm platform', 'application performance monitoring', 'observability vendor', 'tracing vendor'],
    members: ['datadog', 'newrelic', 'dynatrace', 'appdynamics', 'honeycomb', 'lightstep', 'elastic apm', 'instana'],
  },
  'tracing instrumentation': {
    phrases: ['tracing library', 'tracing instrumentation', 'tracing standard', 'tracing backend'],
    members: ['opentelemetry', 'jaeger', 'zipkin', 'opentracing', 'grafana tempo'],
  },
  'log management': {
    phrases: ['log management', 'logging platform', 'log aggregation'],
    members: ['splunk', 'sumo logic', 'loggly', 'papertrail', 'graylog', 'elk', 'loki', 'logz.io'],
  },
  'error tracking': {
    phrases: ['error tracking', 'crash reporting', 'error monitoring'],
    members: ['sentry', 'bugsnag', 'rollbar', 'raygun', 'crashlytics'],
  },
  'CI service': {
    phrases: ['ci server', 'ci service', 'ci platform', 'ci cd platform', 'build server'],
    members: ['jenkins', 'githubactions', 'circleci', 'gitlab ci', 'travis ci', 'buildkite', 'teamcity', 'bitbucket pipelines', 'azure pipelines', 'drone'],
  },
  'container orchestrator': {
    phrases: ['container orchestrator', 'container orchestration', 'container platform'],
    members: ['kubernetes', 'ecs', 'nomad', 'docker swarm', 'openshift', 'eks', 'gke', 'aks'],
  },
  'infrastructure as code': {
    phrases: ['infrastructure as code', 'iac tool'],
    members: ['terraform', 'pulumi', 'cloudformation', 'aws cdk', 'opentofu', 'crossplane'],
  },
  'cloud provider': {
    phrases: ['cloud provider', 'public cloud', 'hyperscaler'],
    members: ['aws', 'gcp', 'azure', 'oracle cloud', 'digitalocean', 'alibaba cloud'],
  },
  'serverless platform': {
    phrases: ['serverless functions', 'function as a service', 'faas platform'],
    members: ['lambda', 'cloud functions', 'azure functions', 'cloudflare workers', 'vercel functions'],
  },
  'hosting platform': {
    phrases: ['paas', 'hosting provider', 'platform as a service'],
    members: ['heroku', 'vercel', 'netlify', 'render', 'fly.io', 'railway'],
  },
  'CDN': {
    phrases: ['cdn', 'content delivery network', 'edge network'],
    members: ['cloudflare', 'fastly', 'akamai', 'cloudfront', 'bunny cdn'],
  },
  'object storage': {
    phrases: ['object storage', 'blob storage', 'object store'],
    members: ['s3', 'gcs', 'azure blob storage', 'minio', 'cloudflare r2', 'backblaze b2'],
  },
  'secrets manager': {
    phrases: ['secrets manager', 'secret store', 'secrets management', 'secrets vault'],
    members: ['hashicorp vault', 'aws secrets manager', 'doppler', 'azure key vault', 'infisical'],
  },
  'payment provider': {
    phrases: ['payment provider', 'payment gateway', 'payment processor', 'psp'],
    members: ['stripe', 'adyen', 'braintree', 'paypal', 'checkout.com', 'square', 'mollie'],
  },
  'email provider': {
    phrases: ['email provider', 'transactional email', 'email service provider'],
    members: ['sendgrid', 'mailgun', 'amazon ses', 'postmark', 'mailchimp', 'sparkpost', 'resend'],
  },
  'SMS provider': {
    phrases: ['sms provider', 'sms gateway'],
    members: ['twilio', 'vonage', 'messagebird', 'sinch', 'plivo'],
  },
  'push notification service': {
    phrases: ['push notification service', 'push provider'],
    members: ['firebase cloud messaging', 'onesignal', 'pusher', 'airship', 'braze'],
  },
  'LLM provider': {
    phrases: ['llm provider', 'llm api', 'foundation model provider', 'hosted llm'],
    members: ['openai', 'anthropic', 'gemini', 'mistral', 'cohere', 'bedrock', 'azure openai'],
  },
  'end-to-end test framework': {
    phrases: ['e2e framework', 'end to end test framework', 'browser testing framework', 'ui test framework'],
    members: ['cypress', 'playwright', 'selenium', 'puppeteer', 'webdriverio', 'testcafe'],
  },
  'monorepo build tool': {
    phrases: ['monorepo tool', 'build system'],
    members: ['nx', 'turborepo', 'lerna', 'bazel', 'pants', 'rush'],
  },
  'ticketing and support desk': {
    phrases: ['support desk', 'helpdesk tool', 'help desk tool', 'ticketing system'],
    members: ['zendesk', 'freshdesk', 'intercom', 'jira service management', 'servicenow', 'help scout'],
  },
  'CRM': {
    phrases: ['crm', 'customer relationship management'],
    members: ['salesforce', 'hubspot', 'pipedrive', 'dynamics 365', 'zoho crm'],
  },
  'video and voice SDK': {
    phrases: ['video sdk', 'voice sdk', 'webrtc platform'],
    members: ['agora', 'twilio video', 'vonage video', 'daily.co', 'livekit'],
  },
  'maps provider': {
    phrases: ['maps provider', 'mapping sdk', 'maps sdk', 'geocoding provider'],
    members: ['google maps', 'mapbox', 'here maps', 'openstreetmap', 'tomtom'],
  },
  'container registry': {
    phrases: ['container registry', 'image registry'],
    members: ['docker hub', 'ecr', 'gcr', 'artifact registry', 'harbor', 'quay'],
  },
  'artifact repository': {
    phrases: ['artifact repository', 'package registry', 'binary repository'],
    members: ['artifactory', 'nexus', 'github packages', 'verdaccio'],
  },
};

const toks = (s) => normalize(s).split(' ').filter(Boolean);

// Compiled once: every phrase and member as a token sequence, with its categories.
const PHRASES = [];
const MEMBERS = [];
for (const [name, cat] of Object.entries(CATEGORIES)) {
  for (const p of cat.phrases) PHRASES.push({ tokens: toks(p), category: name, text: p });
  for (const m of cat.members) MEMBERS.push({ tokens: toks(m), category: name, text: m });
}
// longest first, so "firebase cloud messaging" wins over anything shorter inside it
PHRASES.sort((a, b) => b.tokens.length - a.tokens.length);
MEMBERS.sort((a, b) => b.tokens.length - a.tokens.length);

const MEMBER_CATEGORIES = new Map();
for (const m of MEMBERS) {
  const key = m.tokens.join(' ');
  if (!MEMBER_CATEGORIES.has(key)) MEMBER_CATEGORIES.set(key, new Set());
  MEMBER_CATEGORIES.get(key).add(m.category);
}

function containsSeq(hay, needle) {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

/**
 * The categories an option belongs to, and the member it was recognised as.
 * "Datadog APM" -> {member: 'datadog', categories: ['APM vendor']}. Members must appear whole
 * inside the option's own words, so "Firebase Cloud Messaging" is not Firebase Auth.
 * @param {string} option
 * @returns {{member: string, categories: string[]} | null}
 */
export function categoriesOf(option) {
  const optToks = toks(option);
  for (const m of MEMBERS) {
    if (containsSeq(optToks, m.tokens) >= 0) {
      const key = m.tokens.join(' ');
      return { member: key, categories: [...MEMBER_CATEGORIES.get(key)] };
    }
  }
  return null;
}

/**
 * Category words and member products named in already-tokenised text.
 * @param {string[]} tokens from tokenize() (aliases applied, lowercased)
 * @returns {{kind: 'phrase'|'member', start: number, end: number, categories: string[], text: string}[]}
 */
export function findCategoryMentions(tokens) {
  const taken = new Array(tokens.length).fill(false);
  const out = [];
  const scan = (list, kind) => {
    for (const entry of list) {
      for (let i = 0; i + entry.tokens.length <= tokens.length; i++) {
        let ok = true;
        for (let j = 0; j < entry.tokens.length; j++) {
          if (taken[i + j] || tokens[i + j] !== entry.tokens[j]) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        for (let j = 0; j < entry.tokens.length; j++) taken[i + j] = true;
        const key = entry.tokens.join(' ');
        out.push({
          kind,
          start: i,
          end: i + entry.tokens.length - 1,
          categories: kind === 'member' ? [...MEMBER_CATEGORIES.get(key)] : [entry.category],
          text: kind === 'member' ? key : entry.text,
        });
      }
    }
  };
  scan(MEMBERS, 'member');
  scan(PHRASES, 'phrase');
  return out.sort((a, b) => a.start - b.start);
}
