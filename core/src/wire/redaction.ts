import { REDACTED_VALUE, RETICLE_URL_PARAM } from './constants/constants.js';
import { URL_RAW } from './net.js';

/**
 * Wire redaction rules — which field names carry credentials, and which VALUE shapes are secrets
 * regardless of the field they sit in.
 *
 * These live in core because they are a property of the wire, not of one side of it: the browser
 * SDK and the driven path (which captures request bodies raw off the network stack) both redact
 * with them, and a security regex is the worst possible place to have two copies drift.
 */
// `pass[-_]?phrase` is the fourth spelling of the first three. There is no benign field called
// `passphrase`: it is what an SSH key, a keystore, an encrypted backup and a wallet all call their
// secret, so it is a gap rather than a judgement call.
//
// The one-time codes are the second family. They expire, which is what makes them easy to wave
// away, but the window in which one is useful is the window in which a drive is running, and the
// journal is written to disk and read back later. `(otp|totp|mfa|recovery|backup)[-_]?codes?`
// carries the camelCase spellings too, since `[-_]?` is optional and the rule is case-insensitive.
// Bare `otp`/`totp` are boundary-anchored: unanchored they fire inside ordinary words.
// `code` on its own is deliberately NOT here — `statusCode`, `postcode`, `couponCode` and
// `countryCode` are ordinary app data an agent needs in order to reach a verdict.
//
// `token` must match auth CREDENTIALS, not compound design fields. Bare/separated `token(s)` and
// auth-prefixed tokens (accessToken, auth_token, sessionToken, …) are redacted; `colorToken`,
// `backgroundToken`, `tokenCount`, `designToken` are NOT — redacting those blinds
// reticle_inspect/reticle_state to legitimate app data. `cookie` is boundary-anchored the same way: it targets the `Cookie` / `Set-Cookie` HTTP HEADER names (which
// bundle the session credential and were the one wire payload reaching the journal + the agent
// unredacted), NOT any key that merely contains the substring — `scopecookie`, `cookieConsent`,
// `cookiePolicy` are legitimate app values an agent may need to read, and stay visible.
// Bare `card` and `pan` are boundary-anchored for the same reason. Without them a checkout POST
// reaches the agent as `{"planId":"team","card":"4111111111111111"}` — `credit_card` and
// `card_number` are not the only spellings, and `card` is what Stripe's own object calls it. The
// anchors keep `discard`, `cardinality` and `panel` visible.
const SENSITIVE_KEY =
  /password|passwd|passcode|pass[-_]?phrase|(?:otp|totp|mfa|recovery|backup)[-_]?codes?|(?:^|[-_])(?:otp|totp)(?=$|[-_])|secret|(?:(?:access|refresh|auth|bearer|api|id|session|csrf|client)[-_]?tokens?|(?:^|[-_])tokens?(?=$|[-_]))|session[-_]?id|(?:^|[-_])(?:sid|pwd|jwt)(?=$|[-_])|authorization|(?:^|[-_])(?:set[-_])?cookie(?=$|[-_])|api[-_]?key|access[-_]?key|private[-_]?key|client[-_]?secret|credit[-_]?card|card[-_]?(?:number|num|no|pan)(?=$|[-_])|(?:^|[-_])(?:card|pan)(?=$|[-_])|cvv|cvc|ssn|(?:^|[-_])(?:signature|sig)$|(?:^|[-_])credential$|x-(?:amz|goog)-(?:signature|credential|security-token)$/i;

/**
 * The built-in rule, always available and never configurable.
 *
 * Separate from `isSensitiveKey` on purpose: the driven path needs a floor that no page-supplied
 * config can lower, and the conformance test needs something to compare an unconfigured policy
 * against. Every existing caller wants `isSensitiveKey`.
 */
export function defaultIsSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key);
}

/**
 * The word for a password, a PIN or a one-time code in other languages.
 *
 * The key rule above is English. A field's accessible name is in the language of the app, so a
 * password field called "Пароль" was not recognised by its name. An SDK before 3.8.0 sends no
 * secret mark, so the name is the only signal the server has for that fill.
 *
 * This list is for field names of recorded fills only. It is not part of the network key rule:
 * `код` and `código` are also ordinary words in a request body ("código postal").
 */
export const CREDENTIAL_FIELD_WORDS = [
  'пароль',
  'гасло',
  'contraseña',
  'contrasena',
  'mot de passe',
  'passwort',
  'kennwort',
  'senha',
  'palavra-passe',
  'wachtwoord',
  'hasło',
  'haslo',
  'heslo',
  'jelszó',
  'şifre',
  'sifre',
  'parola',
  'lösenord',
  'losenord',
  'adgangskode',
  'passord',
  'salasana',
  'κωδικός',
  'סיסמה',
  'كلمة المرور',
  'कूटशब्द',
  'पासवर्ड',
  'পাসওয়ার্ড',
  'パスワード',
  '密码',
  '密碼',
  '비밀번호',
  'mật khẩu',
  'kata sandi',
  'katalaluan',
  'รหัสผ่าน',
  'pin',
  'otp',
  'код',
  'código',
] as const;

/**
 * Scripts that do not put spaces between words, or that join a prefix to the word (Hebrew). A word
 * in them also matches inside a longer label: "パスワードを入力".
 */
const NO_WORD_SPACES =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Hebrew}]/u;
const WORD_CHAR = '[\\p{L}\\p{M}\\p{N}]';

function credentialWordPattern(word: string): string {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[\s-]+/g, '[\\s_-]+');
  return NO_WORD_SPACES.test(word) ? escaped : `(?<!${WORD_CHAR})${escaped}(?!${WORD_CHAR})`;
}

const CREDENTIAL_FIELD_WORD = new RegExp(
  CREDENTIAL_FIELD_WORDS.map(credentialWordPattern).join('|'),
  'iu',
);

/**
 * Whether a field's name says that the field holds a credential, in English or another language.
 *
 * Use it for the name of a field that a recorded fill typed into. The network key rule stays
 * `defaultIsSensitiveKey`.
 */
export function isCredentialFieldName(name: string): boolean {
  return defaultIsSensitiveKey(name) || CREDENTIAL_FIELD_WORD.test(name.normalize('NFC'));
}

/**
 * An app's additions to (and subtractions from) the default rule.
 *
 * Additive by construction: `keys` can only ever redact MORE, and `allow` only exempts from the
 * DEFAULT rule. There is deliberately no way to replace the default set — a user who could would
 * eventually ship an app that leaks, and Reticle would be the thing that recorded it.
 */
export interface RedactionConfig {
  /**
   * Extra keys to redact. A string matches a key name EXACTLY (case-insensitively) — `'code'` does
   * not redact `codeOwner` — and a RegExp is tested against the key. Use a string unless you need a
   * pattern: only strings cross the bridge (see `wireRedactionKeys`).
   */
  keys?: ReadonlyArray<string | RegExp>;
  /**
   * Keys to exempt from the DEFAULT rule, for the false positives every app has its own version of
   * (`designToken`, an internal `sessionId` that is not a credential). Exact, case-insensitive.
   * Loses to `keys`: an explicit redact instruction beats an exemption.
   */
  allow?: readonly string[];
}

/** A resolved rule. An object rather than a bare function so a caller can hold one per session. */
export interface RedactionPolicy {
  isSensitiveKey: (key: string) => boolean;
}

function normalizeNames(values: readonly string[] | undefined): Set<string> {
  const out = new Set<string>();
  for (const value of values ?? []) {
    const trimmed = value.trim().toLowerCase();
    if (trimmed.length > 0) out.add(trimmed);
  }
  return out;
}

/**
 * Resolve a config into a rule.
 *
 * `onWarn` fires ONCE here, at build time, rather than per key: the check runs on every serialized
 * key of every event, so a per-key warning would flood the console of the app it is trying to help.
 */
export function buildRedactionPolicy(
  config?: RedactionConfig,
  onWarn?: (message: string) => void,
): RedactionPolicy {
  const literalKeys = normalizeNames(
    config?.keys?.filter((k): k is string => 'string' === typeof k),
  );
  const patterns = (config?.keys ?? []).filter((k): k is RegExp => k instanceof RegExp);
  const allowed = normalizeNames(config?.allow);
  // Exempting a key the default rule calls a credential is a deliberate choice with a real blast
  // radius: that value now reaches the agent transcript and the on-disk journal. Say it once, name
  // the keys, and say nothing about the ordinary case — an exemption for a key the rule never
  // matched is the false-positive fix this option exists for, and warning about it would train
  // people to ignore the warning that matters.
  const exemptedCredentials = [...allowed].filter(
    (key) => defaultIsSensitiveKey(key) && !literalKeys.has(key),
  );
  if (exemptedCredentials.length > 0 && onWarn !== undefined) {
    onWarn(
      `[reticle] redact.allow is exempting ${exemptedCredentials.join(', ')} from redaction. The ` +
        `default rule treats ${1 === exemptedCredentials.length ? 'that key' : 'those keys'} as a ` +
        `credential, so ${1 === exemptedCredentials.length ? 'its value' : 'their values'} will now ` +
        `reach the agent transcript and the on-disk journal in cleartext.`,
    );
  }
  return {
    isSensitiveKey: (key: string): boolean => {
      const normalized = key.toLowerCase();
      if (literalKeys.has(normalized)) return true;
      for (const pattern of patterns) {
        // `test` on a /g regex advances lastIndex between calls, so the same key alternates
        // true/false. Reset it rather than trusting every caller to omit the flag.
        pattern.lastIndex = 0;
        if (pattern.test(key)) return true;
      }
      if (allowed.has(normalized)) return false;
      return defaultIsSensitiveKey(key);
    },
  };
}

/**
 * The rule in force for THIS process.
 *
 * Ambient rather than threaded through the ~10 call sites that redact, so configuring it changes
 * every one of them at once and adding a new one cannot accidentally opt out. Set by `connect()` in
 * the browser, where one page means one config.
 *
 * The server deliberately does NOT set this. A daemon serves many sessions in one process, so an
 * ambient policy there would let one app's config decide another app's redaction; the driven path
 * holds its own policy per daemon instead, built only from what sessions declared as EXTRA keys.
 */
let activePolicy: RedactionPolicy | undefined;

export function setActiveRedactionPolicy(policy: RedactionPolicy): void {
  activePolicy = policy;
}

export function resetActiveRedactionPolicy(): void {
  activePolicy = undefined;
}

/** Whether a key carries a credential, under the policy in force. */
export function isSensitiveKey(key: string): boolean {
  return activePolicy === undefined ? defaultIsSensitiveKey(key) : activePolicy.isSensitiveKey(key);
}

/** A path segment name that is typically followed by a single-use secret token in the NEXT segment. */
const SENSITIVE_PATH_SEGMENT =
  /^(reset|verify|verification|confirm|activate|invite|magic|magiclink|token|key|oauth|unsubscribe|password)$/i;
/** Only mask a following segment that looks token-like — short ids/words (`reset/form`) are left alone. */
const PATH_TOKEN_MIN_LENGTH = 12;

function utf8Length(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function summarizeEmbeddedUrl(raw: string): string | undefined {
  if (!/^data:/i.test(raw)) return undefined;

  const comma = raw.indexOf(',');
  const header = -1 === comma ? raw.slice(5) : raw.slice(5, comma);
  const [candidateType = '', ...parameters] = header.split(';');
  const mediaType = /^[\w.+-]+\/[\w.+-]+$/.test(candidateType) ? candidateType : 'text/plain';
  const encoding = parameters.some((value) => 'base64' === value.toLowerCase()) ? ';base64' : '';
  const payload = -1 === comma ? '' : raw.slice(comma + 1);
  return `data:${mediaType}${encoding},<…${String(utf8Length(payload))} bytes…>`;
}

/**
 * Redact credential-bearing values in a URL so they don't leak into the agent transcript / flow / run
 * artifacts: query params (`?access_token=…`, signed-URL keys), the authority's userinfo, path-embedded
 * tokens (`/reset/<token>`, `/invite/<token>`), and the fragment an OAuth implicit flow uses. The URL is
 * returned byte-for-byte when nothing matched.
 *
 * Lives in core, beside the key rule, because it is a property of the WIRE rather than of one side of
 * it. It was implemented in the browser SDK, which was the only consumer until the driven path began
 * building NET_DETAIL straight from the network stack: those URLs are raw, and a second copy of this
 * heuristic is the worst possible thing to let drift.
 *
 * `isSensitive` defaults to the ambient rule, which is what the browser wants. The server passes its
 * own session policy explicitly, because a daemon serves many apps in one process and has no ambient
 * rule to consult.
 */
export function redactUrl(
  raw: string,
  isSensitive: (key: string) => boolean = isSensitiveKey,
): string {
  const embeddedSummary = summarizeEmbeddedUrl(raw);
  if (embeddedSummary !== undefined) return embeddedSummary;

  const hashStart = raw.indexOf('#');
  const hash = -1 === hashStart ? '' : raw.slice(hashStart);
  const beforeHash = -1 === hashStart ? raw : raw.slice(0, hashStart);
  const queryStart = beforeHash.indexOf('?');
  const pathPart = -1 === queryStart ? beforeHash : beforeHash.slice(0, queryStart);
  const query = -1 === queryStart ? '' : beforeHash.slice(queryStart + 1);

  let changed = false;

  // Credentials in the authority (`scheme://user:pass@host`) never belong in a transcript.
  // Match to the LAST `@` before the path (`[^/]*@`, greedy), not the first — a password containing
  // `@` (`user:p@ss@host`) otherwise left its tail (`ss@host`) in the clear.
  let authority = pathPart;
  const userinfo = /^([a-z][a-z0-9+.-]*:\/\/)[^/]*@/i.exec(pathPart);
  if (userinfo !== null) {
    authority = `${userinfo[1] ?? ''}${REDACTED_VALUE}@${pathPart.slice(userinfo[0].length)}`;
    changed = true;
  }

  let newQuery = query;
  if (query !== '') {
    const params = new URLSearchParams(query);
    let queryChanged = false;
    for (const key of [...params.keys()]) {
      if (isSensitive(key)) {
        params.set(key, REDACTED_VALUE);
        queryChanged = true;
      }
    }
    if (queryChanged) {
      newQuery = params.toString();
      changed = true;
    }
  }

  const segments = authority.split('/');
  for (let i = 0; i + 1 < segments.length; i++) {
    const name = segments[i];
    const next = segments[i + 1];
    if (
      name !== undefined &&
      next !== undefined &&
      next.length >= PATH_TOKEN_MIN_LENGTH &&
      SENSITIVE_PATH_SEGMENT.test(name)
    ) {
      segments[i + 1] = REDACTED_VALUE;
      changed = true;
    }
  }

  // OAuth implicit flow puts the access_token in the FRAGMENT (`#access_token=…`), and hash-routers carry
  // `?token=…` in the hash — redact sensitive params there too, leaving plain anchors (`#section`) alone.
  //
  // The key is anchored to the delimiter that must precede it rather than being allowed to start
  // anywhere. Unanchored, `([A-Za-z0-9_.-]+)=` can begin at every index of a long run of `-` and
  // rescan the rest of it each time, which is quadratic in the length of the fragment. That was
  // harmless while this only ever ran in the page on the app's own URLs; it runs in the daemon now,
  // over URLs read off the network stack, so the input is no longer the app's to vouch for.
  // Anchoring costs nothing: `#`, `&`, `?` and `/` are already outside the key character class, so
  // every key this matched before began right after one of them.
  let newHash = hash;
  if (hash.length > 1) {
    newHash = hash.replace(
      /(^|[#&?/])([A-Za-z0-9_.-]+)=([^&\s]+)/g,
      (m: string, delimiter: string, key: string) =>
        isSensitive(key) ? `${delimiter}${key}=${REDACTED_VALUE}` : m,
    );
    if (newHash !== hash) changed = true;
  }

  if (!changed) return raw;
  const queryOut = -1 === queryStart ? '' : `?${newQuery}`;
  return `${segments.join('/')}${queryOut}${newHash}`;
}

/**
 * Displayed URL plus, when redaction rewrote it, the raw request for graders.
 *
 * `url` is what the agent reads. `urlRaw` exists only so `urlContains` can still match a public
 * path segment that the heuristic rewrote (`/auth/token/refresh-context`), and so two observations of
 * the same request can be matched to each other. Omitted when nothing changed, so an ordinary request
 * pays nothing.
 */
export function netUrlFields(
  raw: string,
  isSensitive: (key: string) => boolean = isSensitiveKey,
): { url: string } | { url: string; urlRaw: string } {
  const url = redactUrl(raw, isSensitive);
  return url === raw ? { url } : { url, [URL_RAW]: raw };
}

/** Cap on how many declared keys travel in a hello — a bound, not a limit anyone should reach. */
export const MAX_WIRE_REDACT_KEYS = 64;
/** Cap on one declared key's length, so a hello cannot be inflated by a pathological name. */
export const MAX_WIRE_REDACT_KEY_LENGTH = 128;

/**
 * The part of a config that may cross the bridge, so the server redacts an app's own credentials on
 * the driven path too — where request bodies are captured raw from the network stack and never pass
 * through the SDK at all.
 *
 * Two deliberate exclusions, and both are the safe direction of the asymmetry:
 *
 *  - **RegExp entries do not travel.** Compiling a pattern that arrived over a socket and running it
 *    against every key of every request body is a ReDoS surface handed to whatever is on the page.
 *    A dropped pattern means the driven path over-redacts relative to the config, never under.
 *  - **`allow` never travels.** It is the only part of the config that REMOVES redaction, so a page
 *    able to send it could quietly un-redact `password` in the daemon's journal for every session.
 *    The driven path keeps the default floor.
 *
 * Both limitations are documented for users in docs/usage.md ("Extending the redaction rules").
 */
export function wireRedactionKeys(config?: RedactionConfig): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const key of config?.keys ?? []) {
    if (typeof key !== 'string') continue;
    const trimmed = key.trim();
    if (0 === trimmed.length || trimmed.length > MAX_WIRE_REDACT_KEY_LENGTH) continue;
    const normalized = trimmed.toLowerCase();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(trimmed);
    if (out.length >= MAX_WIRE_REDACT_KEYS) break;
  }
  return out;
}

// High-confidence credential SHAPES, redacted regardless of key name — for scanning body/value text where
// a secret can sit under a benign key (`{"note":"<jwt>"}`, `<meta content="sk_live_…">`). Deliberately
// narrow (JWT, known provider prefixes) so it never corrupts legitimate prose the way a broad
// entropy/length heuristic would.
//
// Every entry is a vendor-RESERVED prefix plus a length floor, which is the property that makes the
// rule safe to widen: `github_pattern_matching`, `ASIAN_MARKETS`, and `AIzawa` are all prose that
// starts with one of these prefixes and none of them reaches the floor. A vendor that ships a new
// prefix belongs here; a shape recognisable only by entropy does not.
//
//  - `AKIA` / `ASIA` are both AWS access key ids: long-term and STS-temporary. They are the same 20
//    characters and leak from the same places, so covering one and not the other was an accident of
//    which one got written down first.
//  - `github_pat_` is GitHub's fine-grained token, now the default a user is handed. It does not
//    share the `gh[pousr]_` shape of the classic tokens.
//  - `AIza` is the Google API key handed out for Maps/Firebase/YouTube, the one credential most
//    likely to sit in a front-end request this SDK is watching.
//  - `sk-<product>-` covers the LLM-provider keys (OpenAI `sk-proj-`, Anthropic `sk-ant-`). The
//    product segment is required: bare `sk-` is two characters and would catch prose.
const KNOWN_SECRET =
  /eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}|sk-(?:ant|proj|svcacct|admin)-[A-Za-z0-9_-]{20,}|(?:AKIA|ASIA)[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{22,}|AIza[0-9A-Za-z_-]{35}|xox[baprs]-[A-Za-z0-9-]{10,}|ya29\.[A-Za-z0-9._-]{20,}/g;

/** Redact high-confidence secret shapes anywhere in a text/value, independent of any surrounding key. */
export function scrubKnownSecrets(text: string): string {
  return text.replace(KNOWN_SECRET, REDACTED_VALUE);
}

const RETICLE_MARKS: ReadonlySet<string> = new Set(Object.values(RETICLE_URL_PARAM));

/**
 * Remove Reticle's own lease/HUD query params (`__reticle_session`, etc.) from a URL or route
 * before reporting it to an agent; returned as given when none are present.
 */
export function withoutReticleMarks(raw: string): string {
  const hashStart = raw.indexOf('#');
  const hash = -1 === hashStart ? '' : raw.slice(hashStart);
  const beforeHash = -1 === hashStart ? raw : raw.slice(0, hashStart);
  const queryStart = beforeHash.indexOf('?');
  if (-1 === queryStart) {
    return raw;
  }

  const beforeQuery = beforeHash.slice(0, queryStart);
  const query = beforeHash.slice(queryStart + 1);
  if ('' === query) {
    return raw;
  }

  const params = new URLSearchParams(query);
  if (![...params.keys()].some((key) => RETICLE_MARKS.has(key))) {
    return raw;
  }

  for (const key of [...params.keys()]) {
    if (RETICLE_MARKS.has(key)) {
      params.delete(key);
    }
  }
  const nextQuery = params.toString();
  return `${beforeQuery}${nextQuery ? `?${nextQuery}` : ''}${hash}`;
}
