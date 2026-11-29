/**
 * Small, dependency-free helpers shared by every recipe and checker.
 *
 * Nothing here touches the host: recipes must be pure string generators so that
 * `studio_check` can run without importing the harness, and unit tests can run
 * under plain `node`.
 */

const SLUG_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const RESERVED = new Set(['dsh', 'studio-forge', 'cordis', 'react', 'node'])

/** Validate the slug shape the whole studio keys on. */
export function isValidSlug(slug) {
  return typeof slug === 'string' && slug.length >= 2 && slug.length <= 40 && SLUG_RE.test(slug)
}

/** Slugs that would collide with the harness or with our own package. */
export function isReservedSlug(slug) {
  return RESERVED.has(slug)
}

/** `my-plugin` → `my_plugin` (tool names are snake_case in this harness). */
export function toSnake(slug) {
  return slug.replace(/-/g, '_')
}

/** Package name for a published plugin: the slug itself, unscoped by design. */
export function packageName(slug) {
  return slug
}

/* ------------------------------------------------------------------ semver */

/** Parse `1.2.3`, `1.2.3-rc.4`, `0.2.2-0`; returns null when malformed. */
export function parseVersion(input) {
  if (typeof input !== 'string') return null
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(input.trim())
  if (!m) return null
  return {
    raw: input.trim(),
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] ? m[4].split('.') : []
  }
}

function comparePre(a, b) {
  if (!a.length && !b.length) return 0
  if (!a.length) return 1 // release > pre-release
  if (!b.length) return -1
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i]
    const y = b[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const nx = /^\d+$/.test(x)
    const ny = /^\d+$/.test(y)
    if (nx && ny) {
      const d = Number(x) - Number(y)
      if (d !== 0) return d > 0 ? 1 : -1
    } else if (nx !== ny) {
      return nx ? -1 : 1
    } else if (x !== y) {
      return x > y ? 1 : -1
    }
  }
  return 0
}

/** Standard semver ordering (-1 / 0 / 1). */
export function compareVersions(a, b) {
  const va = parseVersion(a)
  const vb = parseVersion(b)
  if (!va || !vb) throw new Error(`compareVersions: invalid version ${!va ? a : b}`)
  for (const k of ['major', 'minor', 'patch']) {
    if (va[k] !== vb[k]) return va[k] > vb[k] ? 1 : -1
  }
  return comparePre(va.pre, vb.pre)
}

function comparatorSatisfied(version, op, target) {
  const cmp = compareVersions(version, target)
  switch (op) {
    case '>=':
      return cmp >= 0
    case '>':
      return cmp > 0
    case '<=':
      return cmp <= 0
    case '<':
      return cmp < 0
    case '=':
      return cmp === 0
    default:
      return false
  }
}

function expandToken(token) {
  // `^1.2.3` / `~1.2.3` / bare `1.2.3` → comparator sets
  if (token.startsWith('^')) {
    const base = token.slice(1)
    const v = parseVersion(base)
    if (!v) return null
    const upper = v.major > 0 ? `${v.major + 1}.0.0` : v.minor > 0 ? `0.${v.minor + 1}.0` : `0.0.${v.patch + 1}`
    return [[`>=${base}`], [`<${upper}`]]
  }
  if (token.startsWith('~')) {
    const base = token.slice(1)
    const v = parseVersion(base)
    if (!v) return null
    return [[`>=${base}`], [`<${v.major}.${v.minor + 1}.0`]]
  }
  const m = /^(>=|<=|>|<|=)?(.+)$/.exec(token)
  if (!m) return null
  const op = m[1] ?? '='
  if (!parseVersion(m[2])) return null
  return [[`${op}${m[2]}`]]
}

/** Syntax check for an `engines.dsh` range (no version supplied). */
export function isValidRange(range) {
  if (typeof range !== 'string' || !range.trim()) return false
  for (const alt of range.split('||')) {
    const trimmed = alt.trim()
    if (!trimmed) return false
    // hyphen range `a - b`
    if (/\s-\s/.test(trimmed)) {
      const [lo, hi] = trimmed.split(/\s-\s/)
      if (!parseVersion(lo) || !parseVersion(hi)) return false
      continue
    }
    for (const token of trimmed.split(/\s+/)) {
      if (!expandToken(token)) return false
    }
  }
  return true
}

/** Does `version` satisfy `range`? Returns boolean; throws on malformed input. */
export function satisfies(version, range) {
  if (!parseVersion(version)) throw new Error(`satisfies: invalid version ${version}`)
  if (!isValidRange(range)) throw new Error(`satisfies: invalid range ${range}`)
  for (const alt of range.split('||')) {
    const src = alt.trim()
    let ok = true
    if (/\s-\s/.test(src)) {
      const [lo, hi] = src.split(/\s-\s/)
      ok = comparatorSatisfied(version, '>=', lo) && comparatorSatisfied(version, '<=', hi)
      if (ok) return true
      continue
    }
    const tokens = src.split(/\s+/)
    for (const token of tokens) {
      for (const [expr] of expandToken(token)) {
        const m = /^(>=|<=|>|<|=)(.+)$/.exec(expr)
        if (!comparatorSatisfied(version, m[1], m[2])) {
          ok = false
          break
        }
      }
      if (!ok) break
    }
    if (ok) return true
  }
  return false
}

/**
 * Supported DSH host range for v1.5.
 *
 * The floor starts at `0.2.2-rc.1` so rc.1/rc.2/rc.3 prereleases and a future
 * `0.2.2` stable build are accepted; the upper bound stays below `0.3.0` until
 * a breaking minor is revalidated. This range reserves room for an unreleased
 * `0.2.3` without claiming it has been verified.
 */
export const SUPPORTED_DSH_RANGE = '>=0.2.2-rc.1 <0.3.0'

/** Lower bound of SUPPORTED_DSH_RANGE, as a comparable version string. */
export const MIN_DSH_VERSION = '0.2.2-rc.1'

/** Host versions with a complete recorded L3 + executable L5/UI baseline in this environment. */
export const VERIFIED_DSH_HOST_VERSIONS = ['0.2.2-rc.3']

/** Host versions with partial isolated L3 evidence only; L5/UI parity is not closed. */
export const PARTIAL_VERIFIED_DSH_HOST_VERSIONS = ['0.2.2-rc.2']

export function hostRangeFor(hostVersion) {
  const v = parseVersion(hostVersion)
  if (!v) throw new Error(`hostRangeFor: invalid host version ${hostVersion}`)
  return SUPPORTED_DSH_RANGE
}

/**
 * Read-only compatibility guard.
 *
 * The meta-plugin never installs, patches, or upgrades DSH. This helper only
 * classifies the current host version against the recorded verified baseline
 * and returns a warning the tool/check surface can show to the user.
 */
export function hostCompatibilityGuard(hostVersion) {
  const version = typeof hostVersion === 'string' ? hostVersion.trim() : ''
  const parsed = parseVersion(version)
  const baseRecommendation =
    '查阅 README 的验证基线声明；使用未验证宿主前先完成隔离 L3/L5/UI 复测，或更新到兼容的元插件版本。'

  if (!parsed) {
    return {
      status: 'invalid',
      hostVersion: version,
      inSupportedRange: false,
      verifiedVersion: false,
      continueAtOwnRisk: false,
      warning: `无法解析宿主版本 ${version || '(空)'}；元插件未验证该宿主版本。`,
      supportedRange: SUPPORTED_DSH_RANGE,
      minVersion: MIN_DSH_VERSION,
      installHint: null,
      recommendation: baseRecommendation
    }
  }

  let inSupportedRange = false
  try {
    inSupportedRange = satisfies(version, SUPPORTED_DSH_RANGE)
  } catch {
    inSupportedRange = false
  }
  const verifiedVersion = VERIFIED_DSH_HOST_VERSIONS.includes(version)
  const partialVerified = PARTIAL_VERIFIED_DSH_HOST_VERSIONS.includes(version)
  const newerThanVerifiedBaseline = compareVersions(version, '0.2.2-rc.3') > 0

  let status
  let warning = null
  if (!inSupportedRange) status = 'out-of-range'
  else if (verifiedVersion) status = 'verified'
  else if (partialVerified) status = 'partial-verified'
  else if (newerThanVerifiedBaseline) status = 'unverified-newer-baseline'
  else status = 'unverified-in-range'

  if (status === 'verified') {
    warning = null
  } else if (status === 'out-of-range') {
    // Below the floor is the one case where the install itself is rejected by
    // pnpm; say that in plain words instead of only quoting the range.
    warning =
      compareVersions(version, MIN_DSH_VERSION) < 0
        ? `当前宿主 ${version} 低于 studio-forge 要求的 ${MIN_DSH_VERSION}（engines.dsh ${SUPPORTED_DSH_RANGE}）；pnpm 会直接拒绝安装。请先升级宿主，完整验证版本为 0.2.2-rc.3。`
        : `当前宿主 ${version} 不在 engines.dsh 范围 ${SUPPORTED_DSH_RANGE}；元插件未验证该版本，不得承诺兼容。`
  } else if (status === 'partial-verified') {
    warning = `当前宿主 ${version} 仅完成隔离 L3 安装/激活/卸载对照，未在该版本完成全量 L5/UI 验证；继续操作需自行确认风险。`
  } else if (status === 'unverified-newer-baseline') {
    warning = `当前宿主 ${version} 晚于已验证基线 0.2.2-rc.3（含 0.2.3 及之后版本）；元插件未验证该宿主版本，请查阅兼容性说明，继续操作需自行确认风险。`
  } else {
    warning = `当前宿主 ${version} 在 engines.dsh 范围内，但未做全量验证；继续操作需自行确认风险。`
  }

  return {
    status,
    hostVersion: version,
    supportedRange: SUPPORTED_DSH_RANGE,
    minVersion: MIN_DSH_VERSION,
    installHint:
      status === 'out-of-range'
        ? `升级宿主到 ${SUPPORTED_DSH_RANGE}（已验证 ${VERIFIED_DSH_HOST_VERSIONS.join(' / ')}）后再 dsh plugin add`
        : null,
    inSupportedRange,
    verifiedVersion,
    partialVerified,
    continueAtOwnRisk: status !== 'invalid',
    warning,
    recommendation: baseRecommendation
  }
}

/* ------------------------------------------------------------------ strings */

/** Single-quote one POSIX argv element; throws when it cannot be made safe. */
export function shellQuote(value) {
  const s = String(value)
  if (s.includes('\u0000')) throw new Error('shellQuote: NUL byte in argument')
  return `'${s.replace(/'/g, `'\\''`)}'`
}

/** Truncate text to `max` characters, appending a marker when cut. */
export function truncate(text, max) {
  const s = String(text)
  if (s.length <= max) return s
  return `${s.slice(0, Math.max(0, max - 14))}…[truncated]`
}

/** Escape text for a JS template literal body. */
export function jsString(value) {
  return JSON.stringify(String(value))
}

/**
 * True when a regex source leaves a digit quantifier at the end of the match
 * without a right boundary. `#(\\d{1,6})` on `#1234567` silently returns the
 * 6-digit prefix `123456`, which contradicts any "原样返回" promise.
 *
 * Accepted right boundaries: `(?!\\d)`, `(?=\\D)`, `\\b`, or more pattern text
 * after the quantifier (the caller then owns the boundary).
 */
export function lacksDigitBoundary(pattern) {
  if (typeof pattern !== 'string' || !pattern) return false
  for (const m of pattern.matchAll(/\\(?:d|D)(?:\{\d+(?:,\d+)?\}|[+*])/g)) {
    // Optional group closers between the quantifier and the boundary.
    const rest = pattern.slice(m.index + m[0].length).replace(/^\)+/, '')
    if (rest === '') return true
    if (/^\(\?!(?:\\d|\[0-9\]|\\p{Nd})/.test(rest)) continue
    if (/^\(\?=/.test(rest)) continue
    if (/^\\b/.test(rest)) continue
    // Any other trailing pattern text means this quantifier is not at the edge.
  }
  return false
}
