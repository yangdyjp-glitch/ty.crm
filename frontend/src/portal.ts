export const inPortal = /^\/crm(?:\/|$)/.test(window.location.pathname)
export const crmBase = inPortal ? '/crm' : ''
export const crmHome = crmBase + '/'
export const impersonationKey = 'tyai.crm.impersonation'

export function portalLoginUrl() {
  const { pathname, search, hash } = window.location
  return '/?' + new URLSearchParams({ next: pathname + search + hash })
}

type PortalGrant = { app: string; local_id: string; enabled: boolean }

export async function canOpenSProfile(crmUserId: number): Promise<boolean> {
  if (!inPortal) return false
  const options: RequestInit = {
    credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  }
  const session = await window.fetch('/api/session', options)
  if (!session.ok) return false
  const { user, grants } = await session.json() as { user?: { id: string }; grants?: PortalGrant[] }
  if (!user?.id || !Array.isArray(grants)) return false
  const crm = grants.find(g => g.app === 'crm' && g.enabled === true)
  const profile = grants.find(g => g.app === 's-profile' && g.enabled === true)
  if (crm?.local_id !== String(crmUserId) || !profile?.local_id) return false

  // A portal grant can still point to a disabled site account. Check the destination itself.
  const access = await window.fetch('/s-profile/api/access', options)
  return access.ok && (await access.json()).user?.id === profile.local_id
}

let checkingSession: Promise<boolean> | undefined
let redirectingToLogin = false

export function redirectIfPortalSessionExpired(): Promise<boolean> {
  if (redirectingToLogin) return Promise.resolve(true)
  checkingSession ??= checkPortalSession().finally(() => { checkingSession = undefined })
  return checkingSession
}

async function checkPortalSession() {
  try {
    const response = await window.fetch('/api/session', {
      credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(8000),
    })
    if (!response.ok || (await response.json())?.user !== null) return false
    redirectingToLogin = true
    window.sessionStorage.removeItem(impersonationKey)
    window.location.replace(portalLoginUrl())
    return true
  } catch {
    return false
  }
}
