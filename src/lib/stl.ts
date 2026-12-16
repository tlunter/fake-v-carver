import type { MeshData } from './heightfieldMesh'

/**
 * Binary STL from a stock mesh.
 *
 * The viewer's mesh has x right, y up, z toward the viewer (SVG y down). STL is conventionally Z-up
 * and read in millimetres, so the axes are remapped (x → X, -z → Y, y → Z) and lengths scaled.
 * Triangle winding in the viewer mesh isn't consistently outward (it's drawn double-sided), so each
 * triangle is oriented to agree with its smooth vertex normals.
 *
 * @param mmPerUnit Scale from the mesh's units (inches) to millimetres
 */
export function meshToBinaryStl(mesh: MeshData, mmPerUnit = 25.4): ArrayBuffer {
  const { positions: P, normals: N, indices } = mesh
  const triCount = indices.length / 3
  const buffer = new ArrayBuffer(84 + triCount * 50)
  const view = new DataView(buffer)
  const header = 'Fake V-Carver stock model (mm)'
  for (let i = 0; i < header.length; i++) view.setUint8(i, header.charCodeAt(i))
  view.setUint32(80, triCount, true)

  let o = 84
  for (let t = 0; t < triCount; t++) {
    let a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2]

    // Face normal from the current winding, compared with the averaged vertex normals
    const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2]
    const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2]
    let fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx
    const ax = N[a * 3] + N[b * 3] + N[c * 3]
    const ay = N[a * 3 + 1] + N[b * 3 + 1] + N[c * 3 + 1]
    const az = N[a * 3 + 2] + N[b * 3 + 2] + N[c * 3 + 2]
    if (fx * ax + fy * ay + fz * az < 0) {
      const tmp = b; b = c; c = tmp
      fx = -fx; fy = -fy; fz = -fz
    }
    const len = Math.hypot(fx, fy, fz) || 1

    // Remap to Z-up: (x, y, z) -> (x, -z, y)
    view.setFloat32(o, fx / len, true)
    view.setFloat32(o + 4, -fz / len, true)
    view.setFloat32(o + 8, fy / len, true)
    o += 12
    for (const v of [a, b, c]) {
      view.setFloat32(o, P[v * 3] * mmPerUnit, true)
      view.setFloat32(o + 4, -P[v * 3 + 2] * mmPerUnit, true)
      view.setFloat32(o + 8, P[v * 3 + 1] * mmPerUnit, true)
      o += 12
    }
    view.setUint16(o, 0, true)
    o += 2
  }
  return buffer
}
