export const inPortal = /^\/crm(?:\/|$)/.test(window.location.pathname)
export const crmBase = inPortal ? '/crm' : ''
export const crmHome = crmBase + '/'
export const impersonationKey = 'tyai.crm.impersonation'

export function portalLoginUrl() {
  const { pathname, search, hash } = window.location
  return '/?' + new URLSearchParams({ next: pathname + search + hash })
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
