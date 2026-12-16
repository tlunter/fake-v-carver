import type { RingRequest, RingResult } from './rings'

export interface RingJob {
  promise: Promise<RingResult>
  /** Stops the worker; the promise then never settles. */
  cancel: () => void
}

/** Runs ring generation in a fresh Web Worker so editing passes or offsets never blocks the UI. */
export function computeRingsAsync(request: RingRequest): RingJob {
  const worker = new Worker(new URL('./rings.worker.ts', import.meta.url), { type: 'module' })
  const promise = new Promise<RingResult>((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<RingResult>) => {
      resolve(e.data)
      worker.terminate()
    }
    worker.onerror = e => {
      reject(new Error(e.message))
      worker.terminate()
    }
    worker.postMessage(request)
  })
  return { promise, cancel: () => worker.terminate() }
}
