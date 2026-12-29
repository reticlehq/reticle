/**
 * Daemon-side file upload validation, bridge rewriting, and native leased-tab delivery (#1556).
 *
 * Trust boundary: every `args.path` resolves against the session's project root (one level above
 * `reticleRoot`) plus any opt-in `uploadRoots` in `.reticle.json`, checked after `realpath` so a
 * symlink cannot escape an allowed directory. Sensitive files (`.env*`, `.git/`, `*.pem`, `id_*`,
 * `.npmrc`, `.netrc`, `.aws/`) are always denied.
 *
 * Two transport ceilings apply after path validation:
 * - On an SDK-only tab, bytes cross the JSON WebSocket bridge as base64 inside one frame, capped at
 *   `BRIDGE_UPLOAD_MAX_BYTES` (~576 KiB).
 * - On a leased tab, Playwright hands the file straight to the browser's `<input type="file">` (or
 *   an open native file picker), capped at `LEASE_UPLOAD_MAX_BYTES` (50 MiB).
 */
import {
  ALLOW_OCCLUDED_ARG,
  ActionType,
  DANGEROUS_ACTION_CONFIRM_ARG,
  DIALOG_CONSENT_ARG,
  InputMode,
  MessageKind,
  NATIVE_INPUT_ARG,
  TRANSPORT_LIMITS,
  UPLOAD_LEASE_TARGET_ARG,
  UploadArg,
  asRecord,
  asString,
  type CommandResult,
  type ReticleCommand,
} from '@reticlehq/core';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { homedir } from 'node:os';
import { RETICLE_CONFIG_BASENAME } from '@/command/cli/ports/resolve/cli-port.js';
import { sessionRoot } from '@/memory/project/session-root.js';
import type { PooledFileChooser, PooledUploadPayload } from '@/portal/pool/pool-contract.js';
import type { Session } from '@/portal/session/session.js';
import type { ToolDeps } from './tool-kit.js';

/** Maximum raw bytes that fit in one base64-encoded JSON WebSocket frame (~25% envelope headroom). */
export const BRIDGE_UPLOAD_MAX_BYTES = Math.floor(
  (TRANSPORT_LIMITS.MAX_MESSAGE_BYTES / (4 / 3)) * 0.75,
);

/** Maximum raw bytes accepted on a leased tab via Playwright `setInputFiles` (50 MiB). */
export const LEASE_UPLOAD_MAX_BYTES = 50 * 1024 * 1024;

const MIME_BY_EXT: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.csv': 'text/csv',
  '.txt': 'text/plain',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.zip': 'application/zip',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
};

function mimeFromPath(filePath: string): string {
  return MIME_BY_EXT[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

/**
 * Sensitive path patterns that are refused even inside the project root.
 *
 * Patterns are matched against every resolved path segment (after realpath, so no symlink aliasing).
 */
const DENIED_PATTERNS: ReadonlyArray<RegExp> = [
  /^\.env(\.|$)/i, // .env, .env.local, .env.production …
  /^\.git$/i, // .git directory itself
  /\.pem$/i, // TLS private keys
  /^id_/i, // SSH private keys: id_rsa, id_ed25519 …
  /^\.npmrc$/i, // npm auth tokens
  /^\.netrc$/i, // generic credential store
  /^\.aws$/i, // AWS credentials directory
];

function isDeniedPath(resolvedPath: string): boolean {
  const segments = resolvedPath.split(/[/\\]/);
  return segments.some((seg) => DENIED_PATTERNS.some((re) => re.test(seg)));
}

function expandUserPath(rawPath: string, home: string): string {
  if ('~' === rawPath) {
    return home;
  }
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return join(home, rawPath.slice(2));
  }
  return rawPath;
}

function isInsideRoot(real: string, root: string): boolean {
  const rel = relative(root, real);
  return !rel.startsWith('..') && !isAbsolute(rel);
}

async function readUploadRoots(
  projectRoot: string,
  fs: ToolDeps['fs'],
  home: string,
): Promise<readonly string[]> {
  const configPath = join(projectRoot, RETICLE_CONFIG_BASENAME);
  let raw: string;
  try {
    raw = await fs.readFile(configPath);
  } catch {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if ('object' !== typeof parsed || null === parsed || Array.isArray(parsed)) {
    return [];
  }
  const listed = (parsed as Record<string, unknown>)['uploadRoots'];
  if (!Array.isArray(listed)) {
    return [];
  }
  const roots: string[] = [];
  for (const entry of listed) {
    if ('string' !== typeof entry || 0 === entry.trim().length) {
      continue;
    }
    roots.push(resolve(expandUserPath(entry.trim(), home)));
  }
  return roots;
}

async function resolveUploadPath(
  rawPath: string,
  projectRoot: string,
  fs: ToolDeps['fs'],
  uploadRoots: readonly string[],
  home: string,
): Promise<string> {
  const expanded = expandUserPath(rawPath, home);
  const abs = isAbsolute(expanded) ? expanded : join(projectRoot, expanded);

  const real = await fs.realpath(abs).catch(() => {
    throw new Error(
      `upload path '${rawPath}' could not be read: file not found or not accessible.`,
    );
  });

  const allowed = await Promise.all(
    [projectRoot, ...uploadRoots].map((root) => fs.realpath(root).catch(() => root)),
  );
  if (!allowed.some((root) => isInsideRoot(real, root))) {
    const listed = allowed.map((r) => `'${r}'`).join(', ');
    throw new Error(
      `upload path '${rawPath}' resolves to '${real}', which is outside every allowed upload root ` +
        `(${listed}). Paths must sit under the project directory or an entry in ` +
        `\`.reticle.json\`'s \`uploadRoots\` (e.g. ["~/Downloads"]).`,
    );
  }

  if (isDeniedPath(real)) {
    throw new Error(
      `upload path '${rawPath}' matches a sensitive-file pattern and cannot be read by the daemon. ` +
        'Fixture files for upload tests should live in a dedicated directory (e.g. fixtures/).',
    );
  }

  return real;
}

export interface ResolvedUploadFile {
  rawPath: string;
  realPath: string;
  size: number;
  name: string;
  type: string;
  overrodeMetadata: boolean;
}

function oversizeMessage(rawPath: string, size: number, maxBytes: number): string {
  if (maxBytes === BRIDGE_UPLOAD_MAX_BYTES) {
    return (
      `upload path '${rawPath}' is ${String(size)} bytes, which exceeds the ` +
      `${String(BRIDGE_UPLOAD_MAX_BYTES)} byte bridge upload limit. ` +
      'Open the app in a leased tab (`reticle_lease`) to upload files up to 50 MiB, or use a smaller fixture.'
    );
  }
  return (
    `upload path '${rawPath}' is ${String(size)} bytes, which exceeds the ` +
    `${String(maxBytes)} byte leased-tab upload limit.`
  );
}

/**
 * Validate `innerArgs.path` against the session's allowed upload roots, sensitive-file deny-list,
 * and `maxBytes` ceiling before reading any file bytes.
 */
export async function resolveUploadFile(
  deps: Pick<ToolDeps, 'fs' | 'reticleRoot'>,
  innerArgs: Record<string, unknown>,
  maxBytes: number,
  home: string = homedir(),
): Promise<ResolvedUploadFile | undefined> {
  const rawPath = asString(innerArgs[UploadArg.PATH]);
  if (rawPath === undefined) {
    return undefined;
  }
  const projectRoot = resolve(join(deps.reticleRoot, '..'));
  const uploadRoots = await readUploadRoots(projectRoot, deps.fs, home);
  const realPath = await resolveUploadPath(rawPath, projectRoot, deps.fs, uploadRoots, home);
  const fileStat = await deps.fs.stat(realPath).catch(() => {
    throw new Error(
      `upload path '${rawPath}' could not be read: file not found or not accessible.`,
    );
  });
  if (fileStat.size > maxBytes) {
    throw new Error(oversizeMessage(rawPath, fileStat.size, maxBytes));
  }
  const callerName = asString(innerArgs[UploadArg.NAME]);
  const callerType = asString(innerArgs[UploadArg.TYPE]);
  return {
    rawPath,
    realPath,
    size: fileStat.size,
    name: callerName ?? basename(realPath),
    type: callerType ?? mimeFromPath(realPath),
    overrodeMetadata: callerName !== undefined || callerType !== undefined,
  };
}

async function readUploadBytes(fs: ToolDeps['fs'], resolved: ResolvedUploadFile): Promise<Buffer> {
  const bytes = await fs.readFileBytes(resolved.realPath).catch(() => {
    throw new Error(
      `upload path '${resolved.rawPath}' could not be read: file not found or not accessible.`,
    );
  });
  return Buffer.from(bytes);
}

/**
 * Rewrite `{ path }` on an `upload` action to `{ content, name, type, __base64: true }` for the
 * WebSocket bridge path. All other actions and inline uploads pass through unchanged.
 */
export async function rewriteUploadArgs(
  deps: Pick<ToolDeps, 'fs' | 'reticleRoot'>,
  action: string,
  innerArgs: Record<string, unknown>,
  home: string = homedir(),
): Promise<Record<string, unknown>> {
  if (action !== ActionType.UPLOAD) {
    return innerArgs;
  }
  const resolved = await resolveUploadFile(deps, innerArgs, BRIDGE_UPLOAD_MAX_BYTES, home);
  if (resolved === undefined) {
    return innerArgs;
  }
  const content = (await readUploadBytes(deps.fs, resolved)).toString('base64');
  const {
    [UploadArg.PATH]: _dropped,
    [UploadArg.NAME]: _n,
    [UploadArg.TYPE]: _t,
    ...rest
  } = innerArgs;
  return {
    ...rest,
    [UploadArg.CONTENT]: content,
    [UploadArg.NAME]: resolved.name,
    [UploadArg.TYPE]: resolved.type,
    [UploadArg.BASE64]: true,
  };
}

/** Fill an open native file picker from either a disk path (up to 50 MiB) or inline bytes. */
export async function fillPendingFileChooser(
  deps: Pick<ToolDeps, 'fs' | 'reticleRoot'>,
  chooser: PooledFileChooser,
  innerArgs: Record<string, unknown>,
): Promise<void> {
  const resolved = await resolveUploadFile(deps, innerArgs, LEASE_UPLOAD_MAX_BYTES);
  if (resolved !== undefined) {
    if (!resolved.overrodeMetadata && chooser.setFilePaths !== undefined) {
      await chooser.setFilePaths([resolved.realPath]);
      return;
    }
    const buffer = await readUploadBytes(deps.fs, resolved);
    await chooser.setFiles([{ name: resolved.name, mimeType: resolved.type, buffer }]);
    return;
  }
  const content = asString(innerArgs[UploadArg.CONTENT]) ?? '';
  const buffer = Buffer.from(content, true === innerArgs[UploadArg.BASE64] ? 'base64' : 'utf8');
  await chooser.setFiles([
    {
      name: asString(innerArgs[UploadArg.NAME]) ?? 'file',
      mimeType: asString(innerArgs[UploadArg.TYPE]) ?? 'application/octet-stream',
      buffer,
    },
  ]);
}

const HOLD_MS_ARG = 'holdMs';

const FORWARDED_UPLOAD_FLAGS = [
  ALLOW_OCCLUDED_ARG,
  DANGEROUS_ACTION_CONFIRM_ARG,
  DIALOG_CONSENT_ARG,
  NATIVE_INPUT_ARG,
  HOLD_MS_ARG,
] as const;

async function leaseUploadPayload(
  fs: ToolDeps['fs'],
  resolved: ResolvedUploadFile,
): Promise<PooledUploadPayload> {
  if (!resolved.overrodeMetadata) {
    return [resolved.realPath];
  }
  const buffer = await readUploadBytes(fs, resolved);
  return [{ name: resolved.name, mimeType: resolved.type, buffer }];
}

/**
 * Deliver a disk file on a leased tab via Playwright `setInputFiles`, after asking the page SDK to
 * resolve `ref` and stamp `UPLOAD_LEASE_TARGET_ATTR` onto its `<input type="file">`.
 */
export async function uploadViaLease(
  deps: ToolDeps,
  session: Session,
  command: ReticleCommand,
  actArgs: Record<string, unknown>,
  timeoutMs?: number,
  nextMarker?: () => string,
): Promise<CommandResult> {
  const rawInner = asRecord(actArgs['args']);
  const uploadDeps = { fs: deps.fs, reticleRoot: sessionRoot(deps, session.id) };
  const resolved = await resolveUploadFile(uploadDeps, rawInner, LEASE_UPLOAD_MAX_BYTES);
  if (resolved === undefined || deps.pool === undefined) {
    const rewritten = await rewriteUploadArgs(uploadDeps, ActionType.UPLOAD, rawInner);
    return session.command(command, { ...actArgs, args: rewritten }, timeoutMs);
  }

  if (true !== session.leaseUpload) {
    if (resolved.size <= BRIDGE_UPLOAD_MAX_BYTES) {
      const rewritten = await rewriteUploadArgs(uploadDeps, ActionType.UPLOAD, rawInner);
      return session.command(command, { ...actArgs, args: rewritten }, timeoutMs);
    }
    return {
      kind: MessageKind.COMMAND_RESULT,
      id: ActionType.UPLOAD,
      ok: false,
      error:
        `upload path '${resolved.rawPath}' is ${String(resolved.size)} bytes, which exceeds the ` +
        `${String(BRIDGE_UPLOAD_MAX_BYTES)} byte bridge upload limit, and the page's Reticle SDK ` +
        'predates native leased-tab uploads. Update @reticlehq/browser (or @reticlehq/react) to ' +
        'match @reticlehq/server.',
    };
  }

  const marker = nextMarker?.() ?? deps.pool.nextUploadMarker();
  const markArgs: Record<string, unknown> = { [UPLOAD_LEASE_TARGET_ARG]: marker };
  for (const flag of FORWARDED_UPLOAD_FLAGS) {
    if (flag in rawInner) {
      markArgs[flag] = rawInner[flag];
    }
  }

  const markAnswer = await session.command(command, { ...actArgs, args: markArgs }, timeoutMs);
  if (!markAnswer.ok) {
    return markAnswer;
  }

  const payload = await leaseUploadPayload(deps.fs, resolved);
  const acceptConfirm = true === rawInner[DIALOG_CONSENT_ARG];
  const uploaded = await deps.pool.uploadLease(session.id, marker, payload, acceptConfirm);
  if (!uploaded) {
    throw new Error('leased tab could not deliver the file through Playwright setInputFiles');
  }

  // `setInputFiles` runs after the SDK marker step and does not wait for the app's `input`/`change`
  // handlers or any upload request to settle, so report `settled: false` honestly (#1556).
  const { effect: _markerEffect, ...anchors } = asRecord(markAnswer.result);
  return {
    ...markAnswer,
    result: {
      ...anchors,
      dispatched: true,
      settled: false,
      inputMode: InputMode.REAL,
    },
  };
}
