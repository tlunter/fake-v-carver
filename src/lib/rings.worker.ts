import { computeRings } from './rings'
import type { RingRequest, RingResult } from './rings'

self.onmessage = (e: MessageEvent<RingRequest>) => {
  const result: RingResult = computeRings(e.data)
  postMessage(result)
}
