import * as THREE from 'three'
import type { MeshData } from './heightfieldMesh'

/** Wrap worker-built mesh arrays in a BufferGeometry (cheap: no per-vertex work). */
export function geometryFromMeshData(mesh: MeshData, width: number, height: number, thickness: number): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3))
  geo.setAttribute('color', new THREE.BufferAttribute(mesh.colors, 3, true))
  geo.setIndex(new THREE.BufferAttribute(mesh.indices, 1))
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
