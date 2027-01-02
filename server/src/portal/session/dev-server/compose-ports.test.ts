/**
 * Docker Compose files publish web ports that the host dev script often does not share (reticle#2409).
 */
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import {
  COMPOSE_FILES,
  COMPOSE_UP_COMMAND,
  composeWebPorts,
  detectComposeDevServer,
  parseComposePublishedPorts,
} from './compose-ports.js';

const DIR = '/app';
const at = (file: string): string => join(DIR, file);
const reader = (files: Record<string, string>): ((path: string) => string | undefined) => {
  return (path) => files[path];
};

describe('parseComposePublishedPorts', () => {
  it('parses quoted and unquoted short port mappings', () => {
    const yaml = `
services:
  web:
    build: ./frontend
    ports:
      - "5173:5173"
      - '3000:3000'
      - 8080:80
      - "127.0.0.1:4173:4173"
      - "0.0.0.0:3001:3000/tcp"
      - "[::1]:4200:4200"
`;
    expect(parseComposePublishedPorts(yaml)).toEqual([
      { service: 'web', published: 5173, target: 5173 },
      { service: 'web', published: 3000, target: 3000 },
      { service: 'web', published: 8080, target: 80 },
      { service: 'web', published: 4173, target: 4173 },
      { service: 'web', published: 3001, target: 3000 },
      { service: 'web', published: 4200, target: 4200 },
    ]);
  });

  it('uses default values in env substitutions and skips unresolved host ports', () => {
    const yaml = `
services:
  web:
    ports:
      - "\${WEB_PORT:-5173}:5173"
      - "\${ALT_PORT-3000}:3000"
      - "\${NO_DEFAULT_PORT}:5173"
`;
    expect(parseComposePublishedPorts(yaml)).toEqual([
      { service: 'web', published: 5173, target: 5173 },
      { service: 'web', published: 3000, target: 3000 },
    ]);
  });

  it('parses long syntax port mappings and skips non-TCP protocols', () => {
    const yaml = `
services:
  web:
    ports:
      - target: 5173
        published: 5173
        protocol: tcp
      -
        target: 80
        published: "3080"
      - target: 5173
        published: 5174
        protocol: udp
`;
    expect(parseComposePublishedPorts(yaml)).toEqual([
      { service: 'web', published: 5173, target: 5173 },
      { service: 'web', published: 3080, target: 80 },
    ]);
  });

  it('parses flow lists and flush-indent sequences with CRLF and comments', () => {
    const yaml = [
      'services:',
      '  web:',
      '    ports: ["5173:5173", "3000:3000"] # inline list',
      '  docs:',
      '    ports:',
      '    - "4321:4321" # docs site',
      '    - "5174:5174/tcp"',
    ].join('\r\n');
    expect(parseComposePublishedPorts(yaml)).toEqual([
      { service: 'web', published: 5173, target: 5173 },
      { service: 'web', published: 3000, target: 3000 },
      { service: 'docs', published: 4321, target: 4321 },
      { service: 'docs', published: 5174, target: 5174 },
    ]);
  });

  it('skips container-only ports, ranges, UDP/SCTP, and invalid numbers', () => {
    const yaml = `
services:
  web:
    ports:
      - "5173"
      - "5173-5175:5173-5175"
      - "5173:5173/udp"
      - "5173:5173/sctp"
      - "70000:5173"
      - "0:80"
      - "abc:80"
`;
    expect(parseComposePublishedPorts(yaml)).toEqual([]);
  });

  it('ignores ports outside the top-level services block or nested inside another service key', () => {
    const yaml = `
x-defaults:
  ports:
    - "5173:5173"
services:
  web:
    labels:
      ports:
        - "3000:3000"
    environment:
      - PORT=4000
    ports:
      - "5174:5174"
networks:
  default:
    ports:
      - "8080:80"
`;
    expect(parseComposePublishedPorts(yaml)).toEqual([
      { service: 'web', published: 5174, target: 5174 },
    ]);
  });

  it('ignores comments that appear after quoted values without splitting quoted strings', () => {
    const yaml = `
services:
  web:
    ports:
      - "5173:5173" # vite # dev
`;
    expect(parseComposePublishedPorts(yaml)).toEqual([
      { service: 'web', published: 5173, target: 5173 },
    ]);
  });
});

describe('detectComposeDevServer and composeWebPorts', () => {
  it('detects the published web port from docker-compose.yml', () => {
    const files = {
      [at('docker-compose.yml')]: `
services:
  db:
    image: postgres:16
    ports:
      - "5432:5432"
  frontend:
    build: ./frontend
    ports:
      - "5173:5173"
`,
    };
    expect(detectComposeDevServer(DIR, reader(files))).toEqual({
      file: 'docker-compose.yml',
      command: COMPOSE_UP_COMMAND,
      port: 5173,
      service: 'frontend',
    });
    expect(composeWebPorts(DIR, reader(files))).toEqual([5173]);
  });

  it('detects compose.yaml and follows Compose v2 file precedence', () => {
    expect(COMPOSE_FILES).toEqual([
      'compose.yaml',
      'compose.yml',
      'docker-compose.yaml',
      'docker-compose.yml',
    ]);
    const files = {
      [at('compose.yaml')]: `
services:
  web:
    ports:
      - "3000:3000"
`,
      [at('docker-compose.yml')]: `
services:
  web:
    ports:
      - "5173:5173"
`,
    };
    expect(detectComposeDevServer(DIR, reader(files))).toEqual({
      file: 'compose.yaml',
      command: 'docker compose up',
      port: 3000,
      service: 'web',
    });
  });

  it('checks the next compose file when the first publishes no web port', () => {
    const files = {
      [at('compose.yaml')]: `
services:
  redis:
    ports:
      - "6379:6379"
`,
      [at('docker-compose.yml')]: `
services:
  app:
    ports:
      - "5173:5173"
`,
    };
    expect(detectComposeDevServer(DIR, reader(files))).toEqual({
      file: 'docker-compose.yml',
      command: 'docker compose up',
      port: 5173,
      service: 'app',
    });
  });

  it('prefers web/frontend services over neutral or server services, and skips infra/api services', () => {
    const files = {
      [at('compose.yml')]: `
services:
  minio:
    ports:
      - "9000:9000"
  pgadmin:
    ports:
      - "8080:80"
  api:
    ports:
      - "8000:8000"
  backend:
    ports:
      - "3000:3000"
  proxy:
    ports:
      - "8080:80"
  server:
    ports:
      - "4000:4000"
  frontend:
    ports:
      - "5173:5173"
      - "24678:24678"
`,
    };
    expect(detectComposeDevServer(DIR, reader(files))).toEqual({
      file: 'compose.yml',
      command: 'docker compose up',
      port: 5173,
      service: 'frontend',
    });
    expect(composeWebPorts(DIR, reader(files))).toEqual([5173, 8080, 4000]);
  });

  it('recognizes a custom host port mapped to a web container port', () => {
    const files = {
      [at('compose.yaml')]: `
services:
  web:
    ports:
      - "5180:5173"
      - "3080:80"
`,
    };
    expect(detectComposeDevServer(DIR, reader(files))).toEqual({
      file: 'compose.yaml',
      command: 'docker compose up',
      port: 5180,
      service: 'web',
    });
    expect(composeWebPorts(DIR, reader(files))).toEqual([5180, 3080]);
  });

  it('returns undefined when compose only publishes database, cache, or backend API ports', () => {
    const files = {
      [at('docker-compose.yml')]: `
services:
  db:
    ports:
      - "5432:5432"
  redis:
    ports:
      - "6379:6379"
  api:
    ports:
      - "8000:8000"
`,
    };
    expect(detectComposeDevServer(DIR, reader(files))).toBeUndefined();
    expect(composeWebPorts(DIR, reader(files))).toEqual([]);
  });

  it('returns undefined when no compose file exists', () => {
    expect(detectComposeDevServer(DIR, reader({}))).toBeUndefined();
    expect(composeWebPorts(DIR, reader({}))).toEqual([]);
  });
});
