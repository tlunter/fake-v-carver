import * as THREE from 'three'
import type { MeshData } from './heightfieldMesh'

/** Wrap worker-built mesh arrays in a BufferGeometry (cheap: no per-vertex work). */
/** Browsers cap a single draw at about 30M indices (WebGL max-vert-ids-per-draw); stay well under it. */
const MAX_INDICES_PER_DRAW = 24_000_000

/** Number of draw calls (material slots) the geometry needs. */
export function drawCallCount(mesh: MeshData): number {
  return Math.max(1, Math.ceil(mesh.indices.length / MAX_INDICES_PER_DRAW))
}

export function geometryFromMeshData(mesh: MeshData, width: number, height: number, thickness: number): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3))
  geo.setAttribute('color', new THREE.BufferAttribute(mesh.colors, 3, true))
  geo.setIndex(new THREE.BufferAttribute(mesh.indices, 1))
  // Large meshes are drawn in several ranges; each range uses its own material slot
  const calls = drawCallCount(mesh)
  if (calls > 1) {
    for (let i = 0; i < calls; i++) {
      const start = i * MAX_INDICES_PER_DRAW
      geo.addGroup(start, Math.min(MAX_INDICES_PER_DRAW, mesh.indices.length - start), i)
    }
  }
  // Bounds are known from the stock size, so skip scanning millions of vertices
  geo.boundingBox = new THREE.Box3(
    new THREE.Vector3(-width / 2, 0, -height / 2),
    new THREE.Vector3(width / 2, thickness, height / 2)
  )
  geo.boundingSphere = new THREE.Sphere(
    new THREE.Vector3(0, thickness / 2, 0),
    Math.hypot(width / 2, thickness / 2, height / 2)
  )
  return geo
}
