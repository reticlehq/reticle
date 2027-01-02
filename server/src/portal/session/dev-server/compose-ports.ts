/**
 * Web ports published by a project's Docker Compose file (reticle#2409).
 *
 * When a project runs its web app in Docker, the compose file often publishes a different host port
 * than a local `package.json` dev script. Reading the compose file without adding a runtime YAML
 * dependency keeps `@reticlehq/server` lean while letting the no-session hint name the published
 * URL and `docker compose up` first.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEV_SERVER_PORTS } from '@/command/cli/ports/resolve/cli-port.js';

/** Compose filenames checked in Docker Compose v2 precedence order. */
export const COMPOSE_FILES = [
  'compose.yaml',
  'compose.yml',
  'docker-compose.yaml',
  'docker-compose.yml',
] as const;

/** The command handed to the agent to start a compose-published web service. */
export const COMPOSE_UP_COMMAND = 'docker compose up';

const SERVICES_KEY = 'services';
const PORTS_KEY = 'ports';
const TARGET_KEY = 'target';
const PUBLISHED_KEY = 'published';
const PROTOCOL_KEY = 'protocol';
const TCP_PROTOCOL = 'tcp';

const MAX_PORT = 65_535;
const PORT_DIGITS = /^\d{1,5}$/;
const ENV_DEFAULT_PORT = /\$\{[A-Za-z_][A-Za-z0-9_]*:?-(\d{1,5})\}/g;
const PROTOCOL_SUFFIX = /^(.+)\/([a-z]+)$/i;
const MAPPING_KEY = /^['"]?([A-Za-z0-9_.-]+)['"]?:(?:\s+(.*))?$/;
const SERVICE_TOKEN_SPLIT = /[-_]+/;

/** Container ports that commonly serve HTTP(S) even behind a custom host port. */
const WEB_TARGET_PORTS: ReadonlySet<number> = new Set([80, 443]);

/** Service name tokens that identify infrastructure rather than the user's web app. */
const INFRA_SERVICE_TOKENS: ReadonlySet<string> = new Set([
  'db',
  'database',
  'postgres',
  'postgresql',
  'pg',
  'mysql',
  'mariadb',
  'redis',
  'valkey',
  'mongo',
  'mongodb',
  'memcached',
  'rabbitmq',
  'kafka',
  'nats',
  'zookeeper',
  'elasticsearch',
  'opensearch',
  'qdrant',
  'weaviate',
  'chromadb',
  'clickhouse',
  'couchdb',
  'neo4j',
  'influxdb',
  'minio',
  'mailhog',
  'mailpit',
  'localstack',
  'adminer',
  'pgadmin',
]);

/** Service name tokens that identify a backend API or worker rather than a frontend web app. */
const BACKEND_SERVICE_TOKENS: ReadonlySet<string> = new Set([
  'api',
  'backend',
  'back',
  'worker',
  'celery',
  'scheduler',
]);

/** Service name tokens that identify the primary web app. */
const WEB_SERVICE_TOKENS: ReadonlySet<string> = new Set([
  'web',
  'frontend',
  'front',
  'client',
  'ui',
  'app',
  'site',
  'docs',
  'portal',
  'dashboard',
  'studio',
  'vite',
  'next',
  'nuxt',
  'astro',
]);

const SERVER_TOKEN = 'server';

const ServiceRank = {
  WEB: 0,
  NEUTRAL: 1,
  SERVER: 2,
} as const;
type ServiceRank = (typeof ServiceRank)[keyof typeof ServiceRank];

/** One TCP host-to-container port mapping read from a compose service. */
export interface ComposePortMapping {
  service: string;
  published: number;
  target?: number;
}

/** The compose file, start command, and published web port for this project. */
export interface ComposeDevServer {
  file: string;
  command: string;
  port: number;
  service?: string;
}

interface PendingLongPort {
  service: string;
  published?: number;
  target?: number;
  protocol?: string;
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if (('"' === first && '"' === last) || ("'" === first && "'" === last)) {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
}

function stripYamlComment(line: string): string {
  let quote: "'" | '"' | undefined;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (undefined === ch) {
      continue;
    }
    if ("'" === quote) {
      if ("'" === ch) {
        if ("'" === line[i + 1]) {
          i += 1;
        } else {
          quote = undefined;
        }
      }
      continue;
    }
    if ('"' === quote) {
      if ('\\' === ch) {
        i += 1;
      } else if ('"' === ch) {
        quote = undefined;
      }
      continue;
    }
    if ("'" === ch || '"' === ch) {
      quote = ch;
      continue;
    }
    if ('#' === ch) {
      const prev = line[i - 1];
      if (0 === i || ' ' === prev || '\t' === prev) {
        return line.slice(0, i);
      }
    }
  }
  return line;
}

function leadingSpaces(line: string): number {
  let count = 0;
  while (count < line.length && ' ' === line[count]) {
    count += 1;
  }
  return count;
}

function toPort(value: string): number | undefined {
  const expanded = unquote(value).replace(ENV_DEFAULT_PORT, '$1');
  if (!PORT_DIGITS.test(expanded)) {
    return undefined;
  }
  const port = Number(expanded);
  return port > 0 && port <= MAX_PORT ? port : undefined;
}

function parseMappingKey(text: string): { key: string; value: string } | undefined {
  const match = MAPPING_KEY.exec(text);
  const key = match?.[1];
  if (key === undefined) {
    return undefined;
  }
  return { key, value: (match?.[2] ?? '').trim() };
}

function parseShortPortSpec(service: string, raw: string): ComposePortMapping | undefined {
  let spec = unquote(raw);
  const protoMatch = PROTOCOL_SUFFIX.exec(spec);
  if (protoMatch !== null) {
    const protocol = (protoMatch[2] ?? '').toLowerCase();
    if (TCP_PROTOCOL !== protocol) {
      return undefined;
    }
    spec = protoMatch[1] ?? '';
  }
  spec = spec.replace(ENV_DEFAULT_PORT, '$1');
  if (spec.startsWith('[')) {
    const closeIdx = spec.indexOf(']');
    if (-1 === closeIdx || ':' !== spec[closeIdx + 1]) {
      return undefined;
    }
    spec = spec.slice(closeIdx + 2);
  }
  const parts = spec.split(':');
  let publishedRaw: string | undefined;
  let targetRaw: string | undefined;
  if (2 === parts.length) {
    [publishedRaw, targetRaw] = parts;
  } else if (3 === parts.length) {
    [, publishedRaw, targetRaw] = parts;
  } else {
    return undefined;
  }
  const published = publishedRaw === undefined ? undefined : toPort(publishedRaw);
  if (published === undefined) {
    return undefined;
  }
  const target = targetRaw === undefined ? undefined : toPort(targetRaw);
  return target === undefined ? { service, published } : { service, published, target };
}

function applyLongPortField(item: PendingLongPort, text: string): void {
  const pair = parseMappingKey(text);
  if (pair === undefined) {
    return;
  }
  if (TARGET_KEY === pair.key) {
    const port = toPort(pair.value);
    if (port !== undefined) {
      item.target = port;
    }
  } else if (PUBLISHED_KEY === pair.key) {
    const port = toPort(pair.value);
    if (port !== undefined) {
      item.published = port;
    }
  } else if (PROTOCOL_KEY === pair.key) {
    item.protocol = unquote(pair.value).toLowerCase();
  }
}

function flushLongPort(item: PendingLongPort | undefined, out: ComposePortMapping[]): void {
  if (item === undefined || item.published === undefined) {
    return;
  }
  if (item.protocol !== undefined && TCP_PROTOCOL !== item.protocol) {
    return;
  }
  out.push(
    item.target === undefined
      ? { service: item.service, published: item.published }
      : { service: item.service, published: item.published, target: item.target },
  );
}

/** Extracts published TCP `host:container` port mappings under top-level `services:`. */
export function parseComposePublishedPorts(content: string): ComposePortMapping[] {
  const mappings: ComposePortMapping[] = [];
  let inServices = false;
  let serviceIndent: number | undefined;
  let serviceName: string | undefined;
  let serviceKeyIndent: number | undefined;
  let portsIndent: number | undefined;
  let itemIndent: number | undefined;
  let pendingItem: PendingLongPort | undefined;

  const finishPorts = (): void => {
    flushLongPort(pendingItem, mappings);
    pendingItem = undefined;
    portsIndent = undefined;
    itemIndent = undefined;
  };

  for (const rawLine of content.split(/\r?\n/)) {
    const line = stripYamlComment(rawLine);
    const trimmed = line.trim();
    if (0 === trimmed.length) {
      continue;
    }
    const indent = leadingSpaces(line);

    if (0 === indent) {
      finishPorts();
      const top = parseMappingKey(trimmed);
      inServices = SERVICES_KEY === top?.key;
      serviceIndent = undefined;
      serviceName = undefined;
      serviceKeyIndent = undefined;
      continue;
    }
    if (!inServices) {
      continue;
    }

    if (portsIndent !== undefined) {
      const isListItem = '-' === trimmed || trimmed.startsWith('- ');
      if (isListItem && indent >= portsIndent && serviceName !== undefined) {
        flushLongPort(pendingItem, mappings);
        pendingItem = undefined;
        itemIndent = indent;
        const rest = trimmed.slice(1).trim();
        if (0 === rest.length) {
          pendingItem = { service: serviceName };
        } else if (parseMappingKey(rest) !== undefined) {
          pendingItem = { service: serviceName };
          applyLongPortField(pendingItem, rest);
        } else {
          const parsed = parseShortPortSpec(serviceName, rest);
          if (parsed !== undefined) {
            mappings.push(parsed);
          }
        }
        continue;
      }
      if (pendingItem !== undefined && itemIndent !== undefined && indent > itemIndent) {
        applyLongPortField(pendingItem, trimmed);
        continue;
      }
      finishPorts();
    }

    const pair = parseMappingKey(trimmed);
    if (pair === undefined) {
      continue;
    }
    if (serviceIndent === undefined) {
      serviceIndent = indent;
    }
    if (indent === serviceIndent) {
      serviceName = pair.key;
      serviceKeyIndent = undefined;
      continue;
    }
    if (serviceName === undefined || indent < serviceIndent) {
      continue;
    }
    if (serviceKeyIndent === undefined) {
      serviceKeyIndent = indent;
    }
    if (indent !== serviceKeyIndent || PORTS_KEY !== pair.key) {
      continue;
    }
    if (pair.value.startsWith('[') && pair.value.endsWith(']')) {
      const inner = pair.value.slice(1, -1);
      for (const entry of inner.split(',')) {
        const parsed = parseShortPortSpec(serviceName, entry);
        if (parsed !== undefined) {
          mappings.push(parsed);
        }
      }
    } else if (0 === pair.value.length) {
      portsIndent = indent;
    }
  }

  finishPorts();
  return mappings;
}

function classifyService(name: string): ServiceRank | undefined {
  const tokens = name.toLowerCase().split(SERVICE_TOKEN_SPLIT).filter(Boolean);
  if (tokens.some((token) => INFRA_SERVICE_TOKENS.has(token))) {
    return undefined;
  }
  if (tokens.some((token) => BACKEND_SERVICE_TOKENS.has(token))) {
    return undefined;
  }
  if (tokens.some((token) => WEB_SERVICE_TOKENS.has(token))) {
    return ServiceRank.WEB;
  }
  if (tokens.includes(SERVER_TOKEN)) {
    return ServiceRank.SERVER;
  }
  return ServiceRank.NEUTRAL;
}

function isWebPortMapping(mapping: ComposePortMapping): boolean {
  if (DEV_SERVER_PORTS.has(mapping.published)) {
    return true;
  }
  if (mapping.target === undefined) {
    return false;
  }
  return DEV_SERVER_PORTS.has(mapping.target) || WEB_TARGET_PORTS.has(mapping.target);
}

interface RankedComposePort {
  rank: ServiceRank;
  order: number;
  mapping: ComposePortMapping;
}

function rankedWebMappings(content: string): RankedComposePort[] {
  const ranked: RankedComposePort[] = [];
  const parsed = parseComposePublishedPorts(content);
  for (let i = 0; i < parsed.length; i += 1) {
    const mapping = parsed[i];
    if (mapping === undefined || !isWebPortMapping(mapping)) {
      continue;
    }
    const rank = classifyService(mapping.service);
    if (rank === undefined) {
      continue;
    }
    ranked.push({ rank, order: i, mapping });
  }
  ranked.sort((a, b) => a.rank - b.rank || a.order - b.order);
  return ranked;
}

/** The best published web port from the project's compose file, if any. */
export function detectComposeDevServer(
  directory: string,
  read: (path: string) => string | undefined = readText,
): ComposeDevServer | undefined {
  for (const file of COMPOSE_FILES) {
    const content = read(join(directory, file));
    if (content === undefined) {
      continue;
    }
    const [best] = rankedWebMappings(content);
    if (best !== undefined) {
      return {
        file,
        command: COMPOSE_UP_COMMAND,
        port: best.mapping.published,
        service: best.mapping.service,
      };
    }
  }
  return undefined;
}

/** All unique web host ports published by the project's compose files, ordered by service rank. */
export function composeWebPorts(
  directory: string,
  read: (path: string) => string | undefined = readText,
): number[] {
  const ports = new Set<number>();
  for (const file of COMPOSE_FILES) {
    const content = read(join(directory, file));
    if (content === undefined) {
      continue;
    }
    for (const entry of rankedWebMappings(content)) {
      ports.add(entry.mapping.published);
    }
  }
  return [...ports];
}
