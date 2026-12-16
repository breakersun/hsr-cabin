/**
 * 几何构建与合批工具：
 * - 加权平滑法线圆角盒体（roundedBoxGeometry）：仅 24 顶点 / 44 三角形即可呈现连续圆角高光（比 ExtrudeGeometry 省 82% 面数）
 * - 圆柱/圆管规格（cylSpecToGeo）与异构 BufferGeometry 合批
 * - 合并期零运行开销的顶点环境光遮蔽（Vertex Color AO）
 */

import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CylinderGeometry,
  Euler,
  Matrix4,
  Mesh,
  Quaternion,
  Shape,
  Vector3,
} from 'three'
import type { Material } from 'three'

export interface BoxSpec {
  w: number
  h: number
  d: number
  x: number
  y: number
  z: number
  /** 可选欧拉旋转（弧度） */
  rx?: number
  ry?: number
  rz?: number
  /** 可选圆角半径（>0 时启用 44 面加权平滑法线圆角，消除纸盒硬棱且极省移动端顶点） */
  r?: number
  /** 兼容保留参数 */
  segs?: number
  /** 局部底部顶点亮度倍率（0..1，用于墙根/底座烘焙 AO，默认 1） */
  aoBottom?: number
  /** 局部顶部顶点亮度倍率（0..1，用于顶棚交界/行李架下沿烘焙 AO，默认 1） */
  aoTop?: number
  /** 可选顶点颜色乘数 [r, g, b] */
  tint?: readonly [number, number, number]
}

export interface CylSpec {
  rt: number
  rb: number
  h: number
  x: number
  y: number
  z: number
  segs?: number
  rx?: number
  ry?: number
  rz?: number
  openEnded?: boolean
  aoBottom?: number
  aoTop?: number
  tint?: readonly [number, number, number]
}

const _euler = new Euler()
const _quat = new Quaternion()
const _pos = new Vector3()
const _scale = new Vector3(1, 1, 1)
const _mat = new Matrix4()

/** 生成圆角矩形 2D Shape（中心在原点）。 */
export function roundedRectShape(w: number, h: number, r: number): Shape {
  const hw = w / 2
  const hh = h / 2
  const cr = Math.max(0, Math.min(r, hw * 0.96, hh * 0.96))
  const s = new Shape()
  if (cr <= 1e-4) {
    s.moveTo(-hw, -hh)
    s.lineTo(hw, -hh)
    s.lineTo(hw, hh)
    s.lineTo(-hw, hh)
    s.closePath()
    return s
  }
  s.moveTo(-hw + cr, -hh)
  s.lineTo(hw - cr, -hh)
  s.quadraticCurveTo(hw, -hh, hw, -hh + cr)
  s.lineTo(hw, hh - cr)
  s.quadraticCurveTo(hw, hh, hw - cr, hh)
  s.lineTo(-hw + cr, hh)
  s.quadraticCurveTo(-hw, hh, -hw, hh - cr)
  s.lineTo(-hw, -hh + cr)
  s.quadraticCurveTo(-hw, -hh, -hw + cr, -hh)
  return s
}

/**
 * 移动端专用加权法线圆角盒体（Weighted-Normal Chamfered Box）：
 * - 严格闭合流形：6 主面(12) + 12 圆弧倒角边(24) + 8 圆角顶(8) = 仅 44 个三角形（24 顶点）！
 * - 法线采用主面偏置平滑插值，在 PBR + PMREM 环境光下呈现柔和圆角高光，且 6 个主面保持无畸变平面 UV。
 * - 包围盒精确等于 w × h × d，中心在原点。
 */
export function roundedBoxGeometry(w: number, h: number, d: number, r: number, _segs = 2): BufferGeometry {
  const cr = Math.min(r, w * 0.45, h * 0.45, d * 0.45)
  if (cr <= 0.0015) return new BoxGeometry(w, h, d)

  const hw = w / 2
  const hh = h / 2
  const hd = d / 2
  const ix = Math.max(0.0005, hw - cr)
  const iy = Math.max(0.0005, hh - cr)
  const iz = Math.max(0.0005, hd - cr)

  // 24 顶点：8 个象限角 c = (bx<<2)|(by<<1)|bz，每角 3 个偏移顶点 [0:+/-X主面, 1:+/-Y主面, 2:+/-Z主面]
  const pos = new Float32Array(24 * 3)
  const nor = new Float32Array(24 * 3)
  const uv = new Float32Array(24 * 2)
  const kBlend = 0.38 // 倒角平滑权重：兼顾主面平整度与边缘柔和圆角高光
  const invLen = 1 / Math.hypot(1, kBlend, kBlend)

  const idxOf = (bx: number, by: number, bz: number, axis: 0 | 1 | 2): number =>
    ((bx << 2) | (by << 1) | bz) * 3 + axis

  for (let bx = 0; bx <= 1; bx++) {
    const sx = bx === 1 ? 1 : -1
    for (let by = 0; by <= 1; by++) {
      const sy = by === 1 ? 1 : -1
      for (let bz = 0; bz <= 1; bz++) {
        const sz = bz === 1 ? 1 : -1
        const base = ((bx << 2) | (by << 1) | bz) * 3

        // axis 0: X 面顶点
        const v0 = base
        pos[v0 * 3] = sx * hw
        pos[v0 * 3 + 1] = sy * iy
        pos[v0 * 3 + 2] = sz * iz
        nor[v0 * 3] = sx * invLen
        nor[v0 * 3 + 1] = sy * kBlend * invLen
        nor[v0 * 3 + 2] = sz * kBlend * invLen
        uv[v0 * 2] = sx > 0 ? 1 - bz : bz
        uv[v0 * 2 + 1] = by

        // axis 1: Y 面顶点
        const v1 = base + 1
        pos[v1 * 3] = sx * ix
        pos[v1 * 3 + 1] = sy * hh
        pos[v1 * 3 + 2] = sz * iz
        nor[v1 * 3] = sx * kBlend * invLen
        nor[v1 * 3 + 1] = sy * invLen
        nor[v1 * 3 + 2] = sz * kBlend * invLen
        uv[v1 * 2] = bx
        uv[v1 * 2 + 1] = sy > 0 ? 1 - bz : bz

        // axis 2: Z 面顶点（小桌板/靠背主贴图面，保证正反面完整 0..1 平面映射）
        const v2 = base + 2
        pos[v2 * 3] = sx * ix
        pos[v2 * 3 + 1] = sy * iy
        pos[v2 * 3 + 2] = sz * hd
        nor[v2 * 3] = sx * kBlend * invLen
        nor[v2 * 3 + 1] = sy * kBlend * invLen
        nor[v2 * 3 + 2] = sz * invLen
        uv[v2 * 2] = sz > 0 ? bx : 1 - bx
        uv[v2 * 2 + 1] = by
      }
    }
  }

  const indices: number[] = []
  const tmpA = new Vector3()
  const tmpB = new Vector3()
  const tmpC = new Vector3()
  const e1 = new Vector3()
  const e2 = new Vector3()
  const nRef = new Vector3()

  // 自动校正外法线绕序（CCW），确保任何面/倒角边/角片 100% 朝外不反面
  const pushTriOutward = (a: number, b: number, c: number, ox: number, oy: number, oz: number): void => {
    tmpA.set(pos[a * 3]!, pos[a * 3 + 1]!, pos[a * 3 + 2]!)
    tmpB.set(pos[b * 3]!, pos[b * 3 + 1]!, pos[b * 3 + 2]!)
    tmpC.set(pos[c * 3]!, pos[c * 3 + 1]!, pos[c * 3 + 2]!)
    e1.subVectors(tmpB, tmpA)
    e2.subVectors(tmpC, tmpA)
    nRef.crossVectors(e1, e2)
    if (nRef.x * ox + nRef.y * oy + nRef.z * oz >= 0) {
      indices.push(a, b, c)
    } else {
      indices.push(a, c, b)
    }
  }

  const pushQuadOutward = (
    a: number,
    b: number,
    c: number,
    d: number,
    ox: number,
    oy: number,
    oz: number,
  ): void => {
    pushTriOutward(a, b, c, ox, oy, oz)
    pushTriOutward(a, c, d, ox, oy, oz)
  }

  // 1) 6 个主面
  for (const bx of [0, 1]) {
    const sx = bx === 1 ? 1 : -1
    pushQuadOutward(
      idxOf(bx, 0, 0, 0),
      idxOf(bx, 1, 0, 0),
      idxOf(bx, 1, 1, 0),
      idxOf(bx, 0, 1, 0),
      sx,
      0,
      0,
    )
  }
  for (const by of [0, 1]) {
    const sy = by === 1 ? 1 : -1
    pushQuadOutward(
      idxOf(0, by, 0, 1),
      idxOf(1, by, 0, 1),
      idxOf(1, by, 1, 1),
      idxOf(0, by, 1, 1),
      0,
      sy,
      0,
    )
  }
  for (const bz of [0, 1]) {
    const sz = bz === 1 ? 1 : -1
    pushQuadOutward(
      idxOf(0, 0, bz, 2),
      idxOf(1, 0, bz, 2),
      idxOf(1, 1, bz, 2),
      idxOf(0, 1, bz, 2),
      0,
      0,
      sz,
    )
  }

  // 2) 12 条倒角圆滑棱边：4 条沿 Z（连接 X/Y 面）、4 条沿 Y（连接 X/Z 面）、4 条沿 X（连接 Y/Z 面）
  for (const bx of [0, 1]) {
    const sx = bx === 1 ? 1 : -1
    for (const by of [0, 1]) {
      const sy = by === 1 ? 1 : -1
      pushQuadOutward(
        idxOf(bx, by, 0, 0),
        idxOf(bx, by, 1, 0),
        idxOf(bx, by, 1, 1),
        idxOf(bx, by, 0, 1),
        sx,
        sy,
        0,
      )
    }
    for (const bz of [0, 1]) {
      const sz = bz === 1 ? 1 : -1
      pushQuadOutward(
        idxOf(bx, 0, bz, 0),
        idxOf(bx, 1, bz, 0),
        idxOf(bx, 1, bz, 2),
        idxOf(bx, 0, bz, 2),
        sx,
        0,
        sz,
      )
    }
  }
  for (const by of [0, 1]) {
    const sy = by === 1 ? 1 : -1
    for (const bz of [0, 1]) {
      const sz = bz === 1 ? 1 : -1
      pushQuadOutward(
        idxOf(0, by, bz, 1),
        idxOf(1, by, bz, 1),
        idxOf(1, by, bz, 2),
        idxOf(0, by, bz, 2),
        0,
        sy,
        sz,
      )
    }
  }

  // 3) 8 个圆角角片
  for (const bx of [0, 1]) {
    const sx = bx === 1 ? 1 : -1
    for (const by of [0, 1]) {
      const sy = by === 1 ? 1 : -1
      for (const bz of [0, 1]) {
        const sz = bz === 1 ? 1 : -1
        pushTriOutward(idxOf(bx, by, bz, 0), idxOf(bx, by, bz, 1), idxOf(bx, by, bz, 2), sx, sy, sz)
      }
    }
  }

  const geo = new BufferGeometry()
  geo.setAttribute('position', new BufferAttribute(pos, 3))
  geo.setAttribute('normal', new BufferAttribute(nor, 3))
  geo.setAttribute('uv', new BufferAttribute(uv, 2))
  geo.setIndex(indices)
  return geo
}

/** 按局部 Y 轴高度写入顶点 AO 与色调乘数（运行期 0 GPU 额外开销）。 */
export function applyVertexAo(
  geo: BufferGeometry,
  aoBottom = 1,
  aoTop = 1,
  tint?: readonly [number, number, number],
): BufferGeometry {
  const pos = geo.attributes.position as BufferAttribute | undefined
  if (!pos) return geo
  const count = pos.count
  let minY = Infinity
  let maxY = -Infinity
  for (let i = 0; i < count; i++) {
    const y = pos.getY(i)
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  const span = Math.max(1e-5, maxY - minY)
  const tr = tint ? tint[0] : 1
  const tg = tint ? tint[1] : 1
  const tb = tint ? tint[2] : 1
  const col = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) {
    const t = (pos.getY(i) - minY) / span
    const ao = aoBottom + (aoTop - aoBottom) * t
    col[i * 3] = tr * ao
    col[i * 3 + 1] = tg * ao
    col[i * 3 + 2] = tb * ao
  }
  geo.setAttribute('color', new BufferAttribute(col, 3))
  return geo
}

function transformGeo(
  geo: BufferGeometry,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
): BufferGeometry {
  _euler.set(rx, ry, rz, 'YXZ')
  _quat.setFromEuler(_euler)
  _pos.set(x, y, z)
  _mat.compose(_pos, _quat, _scale)
  geo.applyMatrix4(_mat)
  return geo
}

export function boxSpecToGeo(s: BoxSpec): BufferGeometry {
  const g = s.r && s.r > 0 ? roundedBoxGeometry(s.w, s.h, s.d, s.r) : new BoxGeometry(s.w, s.h, s.d)
  if ((s.aoBottom !== undefined && s.aoBottom !== 1) || (s.aoTop !== undefined && s.aoTop !== 1) || s.tint) {
    applyVertexAo(g, s.aoBottom ?? 1, s.aoTop ?? 1, s.tint)
  }
  return transformGeo(g, s.x, s.y, s.z, s.rx ?? 0, s.ry ?? 0, s.rz ?? 0)
}

export function cylSpecToGeo(s: CylSpec): BufferGeometry {
  const g = new CylinderGeometry(s.rt, s.rb, s.h, s.segs ?? 10, 1, s.openEnded ?? false)
  if ((s.aoBottom !== undefined && s.aoBottom !== 1) || (s.aoTop !== undefined && s.aoTop !== 1) || s.tint) {
    applyVertexAo(g, s.aoBottom ?? 1, s.aoTop ?? 1, s.tint)
  }
  return transformGeo(g, s.x, s.y, s.z, s.rx ?? 0, s.ry ?? 0, s.rz ?? 0)
}

export function mergedBoxes(specs: readonly BoxSpec[]): BufferGeometry {
  const geometries: BufferGeometry[] = []
  for (const s of specs) {
    geometries.push(boxSpecToGeo(s))
  }
  return mergeBufferGeometries(geometries)
}

/**
 * 合并异构 BufferGeometry（同时兼容有 index 的 Box/Cylinder/RoundedBox 与无 index 的 ExtrudeGeometry），
 * 自动补齐 uv 与 color（默认白色 1,1,1），合并后统一释放源几何体。
 */
export function mergeBufferGeometries(geometries: readonly BufferGeometry[]): BufferGeometry {
  const valid = geometries.filter((g) => (g.attributes.position?.count ?? 0) > 0)
  const totalVerts = valid.reduce((n, g) => n + (g.attributes.position?.count ?? 0), 0)
  const pos = new Float32Array(totalVerts * 3)
  const nor = new Float32Array(totalVerts * 3)
  const uv = new Float32Array(totalVerts * 2)
  const col = new Float32Array(totalVerts * 3)
  col.fill(1)
  const indices: number[] = []
  let vOffset = 0
  for (const g of valid) {
    if (!g.attributes.normal) g.computeVertexNormals()
    const gp = g.attributes.position as BufferAttribute
    const gn = g.attributes.normal as BufferAttribute
    const gu = g.attributes.uv as BufferAttribute | undefined
    const gc = g.attributes.color as BufferAttribute | undefined
    const count = gp.count
    for (let i = 0; i < count; i++) {
      const pBase = (vOffset + i) * 3
      pos[pBase] = gp.getX(i)
      pos[pBase + 1] = gp.getY(i)
      pos[pBase + 2] = gp.getZ(i)
      nor[pBase] = gn.getX(i)
      nor[pBase + 1] = gn.getY(i)
      nor[pBase + 2] = gn.getZ(i)
      if (gu) {
        const uBase = (vOffset + i) * 2
        uv[uBase] = gu.getX(i)
        uv[uBase + 1] = gu.getY(i)
      }
      if (gc) {
        col[pBase] = gc.getX(i)
        col[pBase + 1] = gc.getY(i)
        col[pBase + 2] = gc.getZ(i)
      }
    }
    if (g.index) {
      const idx = g.index.array
      for (let i = 0; i < idx.length; i++) indices.push((idx[i] ?? 0) + vOffset)
    } else {
      for (let i = 0; i < count; i++) indices.push(vOffset + i)
    }
    vOffset += count
    g.dispose()
  }
  const out = new BufferGeometry()
  out.setAttribute('position', new BufferAttribute(pos, 3))
  out.setAttribute('normal', new BufferAttribute(nor, 3))
  out.setAttribute('uv', new BufferAttribute(uv, 2))
  out.setAttribute('color', new BufferAttribute(col, 3))
  out.setIndex(indices)
  return out
}

/** 便捷：合并盒列表为 Mesh。 */
export function mergedBoxMesh(specs: readonly BoxSpec[], material: Material): Mesh {
  return new Mesh(mergedBoxes(specs), material)
}

/** 跨模块共享的同材质静态几何桶（合并 cabin + interior 重复材质批次，直降 6+ Draw Calls）。 */
export interface SharedStaticBuckets {
  wallUpper: BufferGeometry[]
  darkPanel: BufferGeometry[]
  metal: BufferGeometry[]
  wood: BufferGeometry[]
  safetyRed: BufferGeometry[]
  glass: BufferGeometry[]
}

export function createStaticBuckets(): SharedStaticBuckets {
  return {
    wallUpper: [],
    darkPanel: [],
    metal: [],
    wood: [],
    safetyRed: [],
    glass: [],
  }
}

