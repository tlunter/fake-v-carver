import type { CutPlan, HeightfieldResult } from './heightfield'
import type { MeshData } from './heightfieldMesh'
import type { WorkerRequest, WorkerResponse } from './heightfield.worker'

export interface WorkerJob<T> {
  promise: Promise<T>
  /** Stops the worker; the promise then never settles. */
  cancel: () => void
}

function runJob(request: WorkerRequest): WorkerJob<WorkerResponse> {
  const worker = new Worker(new URL('./heightfield.worker.ts', import.meta.url), { type: 'module' })
  const promise = new Promise<WorkerResponse>((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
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

/** Simulates the cuts and builds the display mesh off the main thread. */
export function computeStockAsync(
  plan: CutPlan, hideWaste: boolean, quality: 'draft' | 'full'
): WorkerJob<{ result: HeightfieldResult; mesh: MeshData }> {
  const job = runJob({ kind: 'compute', plan, hideWaste, quality })
  return {
    promise: job.promise.then(r => ({ result: r.result!, mesh: r.mesh })),
    cancel: job.cancel,
  }
}

/** Rebuilds just the mesh from an existing simulation (e.g. when toggling hide-waste). */
export function remeshAsync(
  result: HeightfieldResult, width: number, height: number, thickness: number, hideWaste: boolean,
  maxVertices?: number
): WorkerJob<MeshData> {
  const job = runJob({ kind: 'remesh', result, width, height, thickness, hideWaste, maxVertices })
  return { promise: job.promise.then(r => r.mesh), cancel: job.cancel }
}
