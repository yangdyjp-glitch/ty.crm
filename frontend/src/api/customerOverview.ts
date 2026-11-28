import client from './client'
import type { CustomerDetails } from '../pages/CustomerDetail'

async function fetchOverview(id: string, signal?: AbortSignal) {
  const { data } = await client.get<CustomerDetails>(`/customers/${id}`, {
    params: { view: 'overview' },
    noCache: true,
    signal,
  })
  return data
}

/** Hands one explicit list click to its destination in the same authenticated layout. */
export class CustomerOverviewRequests {
  private serial = 0
  private pending?: {
    id: string
    ticket: number
    controller: AbortController
    result: Promise<CustomerDetails>
  }

  start(id: string) {
    this.discardUnless()
    const controller = new AbortController()
    const result = fetchOverview(id, controller.signal)
    // A rejected response can arrive before React mounts the destination.
    void result.catch(() => {})
    const ticket = ++this.serial
    this.pending = { id, ticket, controller, result }
    return ticket
  }

  discardUnless(ticket?: unknown) {
    if (this.pending && this.pending.ticket !== ticket) {
      this.pending.controller.abort()
      this.pending = undefined
    }
  }

  read(id: string, signal?: AbortSignal, ticket?: unknown) {
    const pending = this.pending
    if (!signal || !pending || pending.ticket !== ticket || pending.id !== id) {
      return fetchOverview(id, signal)
    }
    this.pending = undefined
    const abort = () => pending.controller.abort()
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    return pending.result.finally(() => signal.removeEventListener('abort', abort))
  }
}
