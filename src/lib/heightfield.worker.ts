import { computeHeightfield, DRAFT_QUALITY, FULL_QUALITY } from './heightfield'
import type { CutPlan, HeightfieldResult } from './heightfield'
import { buildStockMeshData } from './heightfieldMesh'
import type { MeshData } from './heightfieldMesh'

export type WorkerRequest =
  | { kind: 'compute'; plan: CutPlan; hideWaste: boolean; quality: 'draft' | 'full' }
  | {
      kind: 'remesh'
      result: HeightfieldResult
      width: number
      height: number
      thickness: number
      hideWaste: boolean
      /** Optional vertex budget (e.g. a lighter mesh for file export) */
      maxVertices?: number
    }

export interface WorkerResponse {
  /** Only present for 'compute'; 'remesh' reuses the caller's copy */
  result?: HeightfieldResult
  mesh: MeshData
}

self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const req = e.data
  let response: WorkerResponse
  const transfer: ArrayBuffer[] = []

  if (req.kind === 'compute') {
    const { plan, hideWaste, quality } = req
    const result = computeHeightfield(plan, quality === 'draft' ? DRAFT_QUALITY : FULL_QUALITY)
    const mesh = buildStockMeshData(result, plan.width, plan.height, plan.thickness, { hideWaste })
    response = { result, mesh }
    transfer.push(result.cut.buffer as ArrayBuffer)
    if (result.part) transfer.push(result.part.buffer as ArrayBuffer)
  } else {
    const mesh = buildStockMeshData(req.result, req.width, req.height, req.thickness, {
      hideWaste: req.hideWaste,
      maxVertices: req.maxVertices,
    })
    response = { mesh }
  }

  transfer.push(
    response.mesh.positions.buffer as ArrayBuffer,
    response.mesh.normals.buffer as ArrayBuffer,
    response.mesh.colors.buffer as ArrayBuffer,
    response.mesh.indices.buffer as ArrayBuffer
  )
  postMessage(response, { transfer })
}
