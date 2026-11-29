/** Public surface of studio-forge@0.2.2-rc.3 (2026-11-29; rc.2 + 数字边界 / DRAFT_FROZEN / array claim / truncation check). */

export interface StudioSpec {
  slug: string
  kind: 'tool' | 'service' | 'ui'
  recipe: string
  description: string
  params?: Array<{ name: string; type: string; required?: boolean; description: string }>
  output?: { description: string }
  ui?: { slot: string } | null
  behavior?: Record<string, unknown>
  limits?: { timeoutMs: number; maxOutputChars: number }
  reuse?: { decision: string; reason: string; candidates?: string[] }
}

export interface StudioList {
  items: Array<{ slug: string; kind: string; recipe: string; state: string; l3: { status: string; at: string | null } }>
  drafts: Array<{
    draftId: string
    slug: string
    kind: string
    recipe: string
    openQuestions: Array<{ field: string; message: string }>
  }>
  hostPid: number
  root: string
}

export declare const name: string
export declare const inject: string[]

/** Result of `hostCompatibilityGuard(version)`; `installHint` is non-null only when out of range. */
export interface HostGuard {
  status:
    'verified' | 'partial-verified' | 'unverified-in-range' | 'unverified-newer-baseline' | 'out-of-range' | 'invalid'
  hostVersion: string
  supportedRange: string
  minVersion: string
  installHint: string | null
  inSupportedRange: boolean
  verifiedVersion: boolean
  partialVerified: boolean
  continueAtOwnRisk: boolean
  warning: string | null
  recommendation: string
}

export interface DoctorCheck {
  id:
    | 'host-version'
    | 'host-in-range'
    | 'manifest-main'
    | 'manifest-types'
    | 'bundle-patch'
    | 'slot-catalog'
    | 'state-dir'
    | 'approval-service'
    | string
  ok: boolean
  detail: string
}

/** Shape of `GET /studio/doctor` and `StudioService#doctor()`. */
export interface DoctorReport {
  ok: boolean
  hostVersion: string
  guard: HostGuard
  checks: DoctorCheck[]
  checkedAt: string
}
