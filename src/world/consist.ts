/**
 * 多车厢编组模块（Phase B：PRD §3.1 `[餐车 06车] — [二等座车 05车] — [商务座车 04车] — [司机室 01车]`）：
 * - 共享材质库与静态合批，单节车厢仅 8–13 Draw Calls
 * - 分块距离裁剪（computeVisibleCarIndices）：仅渲染当前车厢与临近可及车厢，严守移动端 <60 Draw Calls / <80k 三角形红线
 */

import {
  BoxGeometry,
  type BufferGeometry,
  CanvasTexture,
  Color,
  DynamicDrawUsage,
  Group,
  InstancedMesh,
  LinearFilter,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  SRGBColorSpace,
  Vector3,
} from 'three'
import { makeAabb, type AABB } from '../physics/collision'
import { BoilerMachine, BusinessSeatMachine } from '../interaction/machines'
import { CAR } from './cabin'
import { boxSpecToGeo, cylSpecToGeo, mergeBufferGeometries, roundedBoxGeometry } from './geo'
import type { MaterialLibrary } from './materials'

export type CarId = 'cafe' | 'economy' | 'business' | 'cab'

export interface CarChunk {
  id: CarId
  carNumber: string
  name: string
  zMin: number
  zMax: number
  group: Group
  colliders: AABB[]
}

export interface BusinessSeatRef {
  index: number
  row: number
  col: number
  label: string
  x: number
  z: number
  windowSide: -1 | 0 | 1
  machine: BusinessSeatMachine
}

const DEG = Math.PI / 180
const AXIS_X = new Vector3(1, 0, 0)

/**
 * 纯函数：按玩家 Z 坐标计算当前所在车厢与需要渲染的车厢掩码（分块裁剪）。
 * 策略：
 * - 当前车厢始终可见
 * - 商务座车（business）与司机室（cab）之间为透明玻璃隔断，始终互见
 * - 其他相邻车厢在距端墙 6.5m 以内自动预加载显示（早于通过台感应门开启，零穿帮）
 */
export function computeVisibleCarIndices(
  playerZ: number,
  cars: readonly Pick<CarChunk, 'id' | 'zMin' | 'zMax'>[],
  preloadMargin = 3.5,
): { currentIdx: number; visible: boolean[] } {
  let currentIdx = 0
  for (let i = 0; i < cars.length; i++) {
    const c = cars[i]!
    if (playerZ >= c.zMin && playerZ <= c.zMax) {
      currentIdx = i
      break
    }
    if (playerZ > c.zMax) currentIdx = i
  }
  const visible = cars.map((c, i) => {
    if (i === currentIdx) return true
    if (Math.abs(i - currentIdx) > 1) return false
    // 商务座与司机室玻璃隔断始终互见
    const curId = cars[currentIdx]?.id
    if ((curId === 'business' && c.id === 'cab') || (curId === 'cab' && c.id === 'business')) {
      return true
    }
    // 距离该邻车边界 <= preloadMargin 时开启显示
    const distToCar = playerZ < c.zMin ? c.zMin - playerZ : playerZ > c.zMax ? playerZ - c.zMax : 0
    return distToCar <= preloadMargin
  })
  return { currentIdx, visible }
}

/** 通用车厢外壳辅助（地板 + 侧墙 + 全景大窗 + 弧顶 + 灯带 + 外侧金红飘带 + 端墙风挡口） */
function buildCarShell(
  centerZ: number,
  halfL: number,
  mats: MaterialLibrary,
  opts: {
    openFront: boolean
    openRear: boolean
    windowBayZs: number[]
    windowHalfW: number
    wallGeos: BufferGeometry[]
    darkGeos: BufferGeometry[]
    metalGeos: BufferGeometry[]
    woodGeos: BufferGeometry[]
    glassGeos: BufferGeometry[]
  },
): { group: Group; colliders: AABB[] } {
  const group = new Group()
  const colliders: AABB[] = []
  const W = CAR.halfW
  const H = CAR.height
  const wallT = 0.1
  const winYMid = (CAR.windowY0 + CAR.windowY1) / 2
  const winH = CAR.windowY1 - CAR.windowY0

  // 地板 + 顶棚 + 灯带 + 外侧飘带
  const floorGeo = boxSpecToGeo({
    w: W * 2,
    h: 0.1,
    d: halfL * 2,
    x: 0,
    y: -0.05,
    z: centerZ,
    tint: [0.88, 0.88, 0.9],
  })
  const floor = new Mesh(floorGeo, mats.floor)
  floor.receiveShadow = true

  const ceilGeo = mergeBufferGeometries([
    boxSpecToGeo({ w: W * 2, h: 0.1, d: halfL * 2, x: 0, y: H + 0.05, z: centerZ, tint: [0.96, 0.96, 0.98] }),
    boxSpecToGeo({ w: 1.32, h: 0.03, d: halfL * 2 - 0.6, x: 0, y: H - 0.012, z: centerZ, r: 0.01 }),
  ])
  const ceiling = new Mesh(ceilGeo, mats.ceiling)

  const stripGeo = mergeBufferGeometries([
    boxSpecToGeo({ w: 0.14, h: 0.026, d: halfL * 2 - 1.2, x: -0.78, y: H - 0.018, z: centerZ, r: 0.01 }),
    boxSpecToGeo({ w: 0.14, h: 0.026, d: halfL * 2 - 1.2, x: 0.78, y: H - 0.018, z: centerZ, r: 0.01 }),
  ])
  const strips = new Mesh(stripGeo, mats.stripOn)

  const liveryGeo = mergeBufferGeometries([
    boxSpecToGeo({ w: 0.02, h: 0.24, d: halfL * 2, x: -(W + 0.11), y: 0.63, z: centerZ }),
    boxSpecToGeo({ w: 0.02, h: 0.16, d: halfL * 2, x: -(W + 0.11), y: 1.87, z: centerZ }),
    boxSpecToGeo({ w: 0.02, h: 0.24, d: halfL * 2, x: W + 0.11, y: 0.63, z: centerZ }),
    boxSpecToGeo({ w: 0.02, h: 0.16, d: halfL * 2, x: W + 0.11, y: 1.87, z: centerZ }),
  ])
  const livery = new Mesh(liveryGeo, mats.livery)
  group.add(floor, ceiling, strips, livery)

  const zStart = centerZ - halfL
  const zEnd = centerZ + halfL
  const sortedBays = [...opts.windowBayZs].sort((a, b) => a - b)

  for (const side of [-1, 1] as const) {
    const x = side * (W + wallT / 2)
    // 下墙 + 上墙 + 弧形内倾顶侧板 + 窗台板
    opts.wallGeos.push(
      boxSpecToGeo({ w: wallT, h: CAR.windowY0, d: halfL * 2, x, y: CAR.windowY0 / 2, z: centerZ, aoBottom: 0.68 }),
      boxSpecToGeo({
        w: wallT,
        h: H - CAR.windowY1,
        d: halfL * 2,
        x,
        y: (CAR.windowY1 + H) / 2,
        z: centerZ,
        aoTop: 0.84,
      }),
      boxSpecToGeo({
        w: 0.28,
        h: 0.055,
        d: halfL * 2 - 0.4,
        x: side * (W - 0.12),
        y: H - 0.12,
        z: centerZ,
        rz: side * 0.48,
        r: 0.016,
      }),
      boxSpecToGeo({
        w: 0.095,
        h: 0.036,
        d: halfL * 2 - 1.2,
        x: side * (W - 0.03),
        y: CAR.windowY0 - 0.012,
        z: centerZ,
        r: 0.014,
      }),
    )
    opts.metalGeos.push(
      boxSpecToGeo({ w: 0.02, h: 0.08, d: halfL * 2 - 0.3, x: side * (W - 0.005), y: 0.04, z: centerZ }),
    )

    // 窗柱与车窗
    let cursor = zStart
    for (const bz of sortedBays) {
      const b0 = bz - opts.windowHalfW
      const b1 = bz + opts.windowHalfW
      if (b0 > cursor + 0.04) {
        opts.wallGeos.push(
          boxSpecToGeo({ w: wallT, h: winH, d: b0 - cursor, x, y: winYMid, z: (cursor + b0) / 2 }),
        )
      }
      const bw = opts.windowHalfW * 2
      opts.darkGeos.push(
        boxSpecToGeo({ w: 0.06, h: 0.036, d: bw + 0.02, x: side * (W + 0.004), y: CAR.windowY1 - 0.025, z: bz }),
        boxSpecToGeo({ w: 0.06, h: 0.036, d: bw + 0.02, x: side * (W + 0.004), y: CAR.windowY0 + 0.025, z: bz }),
      )
      opts.glassGeos.push(
        boxSpecToGeo({ w: 0.018, h: winH - 0.06, d: bw - 0.04, x: side * (W + 0.018), y: winYMid, z: bz }),
      )
      cursor = b1
    }
    if (zEnd > cursor + 0.04) {
      opts.wallGeos.push(
        boxSpecToGeo({ w: wallT, h: winH, d: zEnd - cursor, x, y: winYMid, z: (cursor + zEnd) / 2 }),
      )
    }

    colliders.push(makeAabb(side * (W + wallT / 2), H / 2, centerZ, wallT / 2, H / 2, halfL))
  }

  // 前后端墙
  const ends: [number, boolean][] = [
    [zStart + 0.08, opts.openRear],
    [zEnd - 0.08, opts.openFront],
  ]
  for (const [ez, isOpen] of ends) {
    if (isOpen) {
      const gangHalfW = 0.56
      const sideW = W - gangHalfW
      const lx = -(gangHalfW + sideW / 2)
      const rx = gangHalfW + sideW / 2
      opts.wallGeos.push(
        boxSpecToGeo({ w: sideW, h: H, d: 0.12, x: lx, y: H / 2, z: ez, aoBottom: 0.72 }),
        boxSpecToGeo({ w: sideW, h: H, d: 0.12, x: rx, y: H / 2, z: ez, aoBottom: 0.72 }),
        boxSpecToGeo({ w: gangHalfW * 2, h: H - 2.02, d: 0.12, x: 0, y: (2.02 + H) / 2, z: ez }),
      )
      opts.metalGeos.push(
        boxSpecToGeo({ w: 0.06, h: 2.02, d: 0.14, x: -gangHalfW, y: 1.01, z: ez }),
        boxSpecToGeo({ w: 0.06, h: 2.02, d: 0.14, x: gangHalfW, y: 1.01, z: ez }),
        boxSpecToGeo({ w: gangHalfW * 2 + 0.06, h: 0.06, d: 0.14, x: 0, y: 2.04, z: ez }),
      )
      colliders.push(
        makeAabb(lx, H / 2, ez, sideW / 2, H / 2, 0.12),
        makeAabb(rx, H / 2, ez, sideW / 2, H / 2, 0.12),
      )
    } else {
      opts.wallGeos.push(boxSpecToGeo({ w: W * 2, h: H, d: 0.14, x: 0, y: H / 2, z: ez, aoBottom: 0.72 }))
      opts.woodGeos.push(boxSpecToGeo({ w: W * 1.85, h: 0.16, d: 0.03, x: 0, y: 1.15, z: ez + (ez < centerZ ? 0.09 : -0.09) }))
      colliders.push(makeAabb(0, H / 2, ez, W, H / 2, 0.12))
    }
  }

  return { group, colliders }
}

/** 04 车商务座 1+2 布局安全过道中心 X（介于左单人舱 -0.90 与右双人舱 +0.36 之间，净宽 1.26m，兼容 x=0 风挡直行） */
export const BUSINESS_AISLE_X = -0.27

/** ===================== 04 车：商务座车（1+2 宽体真皮三档全平座椅）===================== */
export class BusinessCar {
  readonly chunk: CarChunk
  readonly seats: BusinessSeatRef[] = []
  private podShellMesh: InstancedMesh
  private cushionMesh: InstancedMesh
  private backMesh: InstancedMesh
  private legRestMesh: InstancedMesh
  private dirty = new Set<number>()
  private mTmp = new Matrix4()
  private pos = new Vector3()
  private quat = new Quaternion()
  private scaleOne = new Vector3(1, 1, 1)
  private highlightColor = new Color(1.45, 1.25, 0.9)
  private normalColor = new Color(1, 1, 1)
  private disposables: { dispose(): void }[] = []

  constructor(mats: MaterialLibrary) {
    const centerZ = 23.0
    const halfL = 11.5
    const wallGeos: BufferGeometry[] = []
    const darkGeos: BufferGeometry[] = []
    const metalGeos: BufferGeometry[] = []
    const woodGeos: BufferGeometry[] = []
    const glassGeos: BufferGeometry[] = []

    const windowBayZs = [14.6, 17.6, 20.6, 23.6, 26.6, 29.6, 32.4]
    const shell = buildCarShell(centerZ, halfL, mats, {
      openFront: true, // 通往司机室（由透明玻璃感应门分隔）
      openRear: true, // 通往二等座车
      windowBayZs,
      windowHalfW: 1.05, // 商务座超宽全景大窗
      wallGeos,
      darkGeos,
      metalGeos,
      woodGeos,
      glassGeos,
    })

    // 商务座前端透明司机室观景隔断（两侧落地透明玻璃，直视司机室仪表盘与 350km/h 前方铁轨！）
    glassGeos.push(
      boxSpecToGeo({ w: 0.92, h: 1.68, d: 0.025, x: -1.06, y: 1.24, z: 34.34 }),
      boxSpecToGeo({ w: 0.92, h: 1.68, d: 0.025, x: 1.06, y: 1.24, z: 34.34 }),
    )
    // 胡桃木雅致侧墙腰线饰条
    for (const side of [-1, 1] as const) {
      woodGeos.push(
        boxSpecToGeo({ w: 0.03, h: 0.14, d: 21.0, x: side * (CAR.halfW - 0.01), y: 0.68, z: centerZ, r: 0.008 }),
      )
    }

    // 暗棕/香槟金真皮材质（商务座专属）
    const leatherMat = new MeshStandardMaterial({
      color: 0x5c3624,
      roughness: 0.42,
      metalness: 0.08,
    })
    const champagneMat = new MeshStandardMaterial({
      color: 0xcbb184,
      roughness: 0.34,
      metalness: 0.48,
    })
    this.disposables.push(leatherMat, champagneMat)

    // 1+2 布局 × 5 排 = 15 座宽体太空舱商务座（全 InstancedMesh）
    const rowZs = [15.4, 19.2, 23.0, 26.8, 30.6]
    const seatXs = [-1.23, 0.68, 1.3]
    const seatLetters = ['A', 'C', 'F']
    const count = rowZs.length * seatXs.length

    // 香槟金半包围太空舱外壳 + 独立鹅颈阅读灯 + 小食托盘台
    const shellGeo = mergeBufferGeometries([
      roundedBoxGeometry(0.6, 0.92, 0.14, 0.04).translate(0, 0.52, -0.46), // 弧形后壳
      roundedBoxGeometry(0.07, 0.64, 0.86, 0.028).translate(-0.285, 0.42, -0.04), // 左扶手隔板
      roundedBoxGeometry(0.07, 0.64, 0.86, 0.028).translate(0.285, 0.42, -0.04), // 右扶手隔板
      roundedBoxGeometry(0.32, 0.03, 0.23, 0.01).translate(0.15, 0.71, 0.35), // 独立侧挂小食托盘
      cylSpecToGeo({ rt: 0.015, rb: 0.015, h: 0.34, x: -0.23, y: 0.92, z: -0.34, segs: 8 }), // 鹅颈阅读灯杆
    ])
    this.podShellMesh = new InstancedMesh(shellGeo, champagneMat, count)

    const cushionGeo = roundedBoxGeometry(0.5, 0.14, 0.56, 0.04)
    const backGeo = mergeBufferGeometries([
      roundedBoxGeometry(0.48, 0.78, 0.12, 0.04).translate(0, 0.39, 0),
      roundedBoxGeometry(0.36, 0.16, 0.14, 0.035).translate(0, 0.74, 0.03), // 宽体真皮头枕
    ])
    const legRestGeo = roundedBoxGeometry(0.46, 0.09, 0.42, 0.03).translate(0, -0.18, 0.16)

    this.cushionMesh = new InstancedMesh(cushionGeo, leatherMat, count)
    this.backMesh = new InstancedMesh(backGeo, leatherMat, count)
    this.legRestMesh = new InstancedMesh(legRestGeo, leatherMat, count)
    for (const m of [this.cushionMesh, this.backMesh, this.legRestMesh]) {
      m.instanceMatrix.setUsage(DynamicDrawUsage)
    }
    // 车厢显隐由 computeVisibleCarIndices 统一裁剪，关闭子 InstancedMesh 默认包围球裁剪以杜绝变形/平躺后射线漏检
    for (const m of [this.podShellMesh, this.cushionMesh, this.backMesh, this.legRestMesh]) {
      m.frustumCulled = false
    }

    let idx = 0
    for (let r = 0; r < rowZs.length; r++) {
      const z = rowZs[r]!
      for (let c = 0; c < seatXs.length; c++) {
        const x = seatXs[c]!
        this.quat.identity()
        this.mTmp.compose(this.pos.set(x, 0, z), this.quat, this.scaleOne)
        this.podShellMesh.setMatrixAt(idx, this.mTmp)

        const machine = new BusinessSeatMachine()
        if (r === 2 && c === 0) {
          // 演示一席默认半躺态
          machine.cycle()
          machine.progress = 0.5
        }
        this.seats.push({
          index: idx,
          row: r,
          col: c,
          label: `商务${r + 1}排${seatLetters[c]}座`,
          x,
          z,
          windowSide: c === 0 ? -1 : c === 2 ? 1 : 0,
          machine,
        })
        this.dirty.add(idx)
        idx++
      }
      // 1+2 碰撞：中央过道 x ∈ [-0.90, +0.36] 净宽 1.26m 畅通（同时兼容 x=0 风挡门洞直行与 BUSINESS_AISLE_X=-0.27 起身落点）
      shell.colliders.push(
        makeAabb(-1.23, 0.55, z, 0.33, 0.55, 0.46),
        makeAabb(0.99, 0.55, z, 0.63, 0.55, 0.46),
      )
    }
    this.podShellMesh.instanceMatrix.needsUpdate = true
    for (const m of [this.podShellMesh, this.cushionMesh, this.backMesh, this.legRestMesh]) {
      for (let i = 0; i < count; i++) m.setColorAt(i, this.normalColor)
      if (m.instanceColor) m.instanceColor.needsUpdate = true
    }

    const glassMesh = new Mesh(mergeBufferGeometries(glassGeos), mats.glass)
    glassMesh.renderOrder = 2
    shell.group.add(
      new Mesh(mergeBufferGeometries(wallGeos), mats.wallUpper),
      new Mesh(mergeBufferGeometries(darkGeos), mats.darkPanel),
      new Mesh(mergeBufferGeometries(metalGeos), mats.metal),
      new Mesh(mergeBufferGeometries(woodGeos), mats.wood),
      glassMesh,
      this.podShellMesh,
      this.cushionMesh,
      this.backMesh,
      this.legRestMesh,
    )

    this.chunk = {
      id: 'business',
      carNumber: '04车',
      name: '商务座',
      zMin: 11.5,
      zMax: 34.5,
      group: shell.group,
      colliders: shell.colliders,
    }
    this.update(0)
  }

  get pickMeshes(): {
    cushion: InstancedMesh
    back: InstancedMesh
    legRest: InstancedMesh
    pod: InstancedMesh
  } {
    return {
      cushion: this.cushionMesh,
      back: this.backMesh,
      legRest: this.legRestMesh,
      pod: this.podShellMesh,
    }
  }

  setHighlight(index: number, part: 'cushion' | 'back' | 'legRest' | 'pod', on: boolean): void {
    const m =
      part === 'cushion'
        ? this.cushionMesh
        : part === 'legRest'
          ? this.legRestMesh
          : part === 'pod'
            ? this.podShellMesh
            : this.backMesh
    m.setColorAt(index, on ? this.highlightColor : this.normalColor)
    if (m.instanceColor) m.instanceColor.needsUpdate = true
  }

  update(dt: number): boolean {
    let any = false
    for (const s of this.seats) {
      if (s.machine.update(dt)) {
        any = true
        this.dirty.add(s.index)
      }
    }
    if (this.dirty.size === 0) return any
    for (const i of this.dirty) {
      const s = this.seats[i]
      if (!s) continue
      const p = s.machine.progress // 0 坐姿 → 0.5 半躺 → 1 全平
      this.quat.identity()
      this.mTmp.compose(this.pos.set(s.x, 0.36, s.z + p * 0.24), this.quat, this.scaleOne)
      this.cushionMesh.setMatrixAt(i, this.mTmp)

      // 靠背倾角：12° → 84°（全平卧姿）
      const backAngle = -(12 + p * 72) * DEG
      this.quat.setFromAxisAngle(AXIS_X, backAngle)
      this.mTmp.compose(this.pos.set(s.x, 0.41, s.z - 0.25 + p * 0.22), this.quat, this.scaleOne)
      this.backMesh.setMatrixAt(i, this.mTmp)

      // 腿托抬升：0° → +82° 水平
      const legAngle = -p * 82 * DEG
      this.quat.setFromAxisAngle(AXIS_X, legAngle)
      this.mTmp.compose(this.pos.set(s.x, 0.36, s.z + 0.26 + p * 0.2), this.quat, this.scaleOne)
      this.legRestMesh.setMatrixAt(i, this.mTmp)
    }
    this.dirty.clear()
    this.cushionMesh.instanceMatrix.needsUpdate = true
    this.backMesh.instanceMatrix.needsUpdate = true
    this.legRestMesh.instanceMatrix.needsUpdate = true
    return any
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose()
  }
}

/** ===================== 06 车：餐车 / 吧台车（胡桃木吧台 + 意式咖啡机 + 餐食展示柜 + 站立观景台）===================== */
export class CafeCar {
  readonly chunk: CarChunk
  readonly coffeeMachine = new BoilerMachine(2.0)
  private coffeeMesh: Mesh
  private coffeeCup: Mesh
  private coffeeLedMat: MeshStandardMaterial
  private disposables: { dispose(): void }[] = []

  constructor(mats: MaterialLibrary) {
    const centerZ = -23.0
    const halfL = 11.5
    const wallGeos: BufferGeometry[] = []
    const darkGeos: BufferGeometry[] = []
    const metalGeos: BufferGeometry[] = []
    const woodGeos: BufferGeometry[] = []
    const porcelainGeos: BufferGeometry[] = []
    const glassGeos: BufferGeometry[] = []

    const windowBayZs = [-31.2, -28.0, -24.8, -21.6, -18.4, -15.2]
    const shell = buildCarShell(centerZ, halfL, mats, {
      openFront: true, // 通往二等座车
      openRear: false, // 列车尾部封墙
      windowBayZs,
      windowHalfW: 0.92,
      wallGeos,
      darkGeos,
      metalGeos,
      woodGeos,
      glassGeos,
    })

    // 1. 左侧胡桃木弧形吧台 + 不锈钢台面边 + 背后餐食冷饮展示柜
    woodGeos.push(
      boxSpecToGeo({ w: 0.72, h: 1.02, d: 6.2, x: -1.18, y: 0.51, z: -20.6, r: 0.03, aoBottom: 0.72 }),
      boxSpecToGeo({ w: 0.94, h: 0.06, d: 6.4, x: -1.12, y: 1.04, z: -20.6, r: 0.02 }),
      // 后置餐盒货架柜体
      boxSpecToGeo({ w: 0.36, h: 1.75, d: 5.4, x: -1.46, y: 0.88, z: -20.6, aoBottom: 0.75 }),
    )
    // 冷饮/盒饭玻璃展示柜（静态餐盒合并入 porcelainGeos = 0 新增 Draw Call）
    glassGeos.push(
      boxSpecToGeo({ w: 0.42, h: 0.52, d: 1.45, x: -0.96, y: 1.32, z: -22.2 }),
    )
    for (let k = 0; k < 6; k++) {
      porcelainGeos.push(
        boxSpecToGeo({ w: 0.16, h: 0.06, d: 0.2, x: -0.96, y: 1.12 + (k % 2) * 0.22, z: -22.7 + Math.floor(k / 2) * 0.46, r: 0.01 }),
      )
    }
    shell.colliders.push(makeAabb(-1.14, 0.8, -20.6, 0.52, 0.8, 3.25))

    // 2. 可交互意式浓缩咖啡机（置于吧台前段 z = -18.8）
    const coffeeGeo = mergeBufferGeometries([
      roundedBoxGeometry(0.36, 0.42, 0.46, 0.025).translate(0, 0.21, 0),
      new BoxGeometry(0.08, 0.12, 0.12).translate(0.18, 0.24, 0),
    ])
    this.coffeeMesh = new Mesh(coffeeGeo, mats.metal)
    this.coffeeMesh.position.set(-0.98, 1.07, -18.8)

    this.coffeeLedMat = new MeshStandardMaterial({
      color: 0x30ff60,
      emissive: 0x30ff60,
      emissiveIntensity: 1.2,
    })
    this.disposables.push(this.coffeeLedMat)
    const led = new Mesh(new BoxGeometry(0.02, 0.03, 0.16), this.coffeeLedMat)
    led.position.set(-0.79, 1.42, -18.8)

    this.coffeeCup = new Mesh(cylSpecToGeo({ rt: 0.038, rb: 0.03, h: 0.09, x: 0, y: 0.045, z: 0, segs: 10 }), mats.porcelain)
    this.coffeeCup.position.set(-0.76, 1.08, -18.8)
    this.coffeeCup.visible = false
    shell.group.add(this.coffeeMesh, led, this.coffeeCup)

    // 3. 右侧靠窗站立观景就餐高台 + 吧台高脚凳（InstancedMesh）
    woodGeos.push(
      boxSpecToGeo({ w: 0.46, h: 0.05, d: 6.2, x: 1.38, y: 1.04, z: -20.6, r: 0.016 }),
    )
    metalGeos.push(
      cylSpecToGeo({ rt: 0.03, rb: 0.04, h: 1.02, x: 1.38, y: 0.51, z: -18.2, segs: 8 }),
      cylSpecToGeo({ rt: 0.03, rb: 0.04, h: 1.02, x: 1.38, y: 0.51, z: -20.6, segs: 8 }),
      cylSpecToGeo({ rt: 0.03, rb: 0.04, h: 1.02, x: 1.38, y: 0.51, z: -23.0, segs: 8 }),
    )
    shell.colliders.push(makeAabb(1.38, 0.6, -20.6, 0.28, 0.6, 3.15))

    const stoolGeo = mergeBufferGeometries([
      cylSpecToGeo({ rt: 0.17, rb: 0.17, h: 0.06, x: 0, y: 0.72, z: 0, segs: 10 }),
      cylSpecToGeo({ rt: 0.028, rb: 0.028, h: 0.7, x: 0, y: 0.35, z: 0, segs: 8 }),
      cylSpecToGeo({ rt: 0.16, rb: 0.18, h: 0.025, x: 0, y: 0.015, z: 0, segs: 10 }),
    ])
    const stoolPositions: [number, number][] = [
      [-0.42, -18.4],
      [-0.42, -19.6],
      [-0.42, -20.8],
      [-0.42, -22.0],
      [0.95, -19.2],
      [0.95, -21.8],
    ]
    const stools = new InstancedMesh(stoolGeo, mats.darkPanel, stoolPositions.length)
    const m = new Matrix4()
    const q = new Quaternion()
    const p = new Vector3()
    const s = new Vector3(1, 1, 1)
    stoolPositions.forEach(([sx, sz], i) => {
      m.compose(p.set(sx, 0, sz), q, s)
      stools.setMatrixAt(i, m)
    })
    stools.instanceMatrix.needsUpdate = true

    // 4. 餐车后段双侧 4 组卡座餐桌（z = -27.5, -30.8）
    for (const tz of [-27.4, -30.8]) {
      for (const side of [-1, 1] as const) {
        const tx = side * 1.12
        woodGeos.push(boxSpecToGeo({ w: 0.88, h: 0.045, d: 0.78, x: tx, y: 0.75, z: tz, r: 0.018 }))
        metalGeos.push(cylSpecToGeo({ rt: 0.04, rb: 0.05, h: 0.74, x: tx, y: 0.37, z: tz, segs: 8 }))
        darkGeos.push(
          boxSpecToGeo({ w: 0.84, h: 0.42, d: 0.42, x: tx, y: 0.24, z: tz - 0.66, r: 0.02 }),
          boxSpecToGeo({ w: 0.84, h: 0.42, d: 0.42, x: tx, y: 0.24, z: tz + 0.66, r: 0.02 }),
        )
        shell.colliders.push(makeAabb(tx, 0.5, tz, 0.48, 0.5, 0.92))
      }
    }

    const glassMesh = new Mesh(mergeBufferGeometries(glassGeos), mats.glass)
    glassMesh.renderOrder = 2
    shell.group.add(
      new Mesh(mergeBufferGeometries(wallGeos), mats.wallUpper),
      new Mesh(mergeBufferGeometries(darkGeos), mats.darkPanel),
      new Mesh(mergeBufferGeometries(metalGeos), mats.metal),
      new Mesh(mergeBufferGeometries(woodGeos), mats.wood),
      new Mesh(mergeBufferGeometries(porcelainGeos), mats.porcelain),
      glassMesh,
      stools,
    )

    this.chunk = {
      id: 'cafe',
      carNumber: '06车',
      name: '餐车吧台',
      zMin: -34.5,
      zMax: -11.5,
      group: shell.group,
      colliders: shell.colliders,
    }
  }

  get coffeeMeshRef(): Mesh {
    return this.coffeeMesh
  }

  pressCoffee(): string {
    const prev = this.coffeeMachine.state
    const ok = this.coffeeMachine.press()
    if (!ok) return '意式咖啡机正在萃取中，请稍候'
    if (prev === 'idle') return '正在现磨萃取热美式咖啡…'
    return '已取走现磨热咖啡'
  }

  update(dt: number): boolean {
    const prev = this.coffeeMachine.state
    this.coffeeMachine.update(dt)
    const active = this.coffeeMachine.state === 'dispensing'
    this.coffeeCup.visible = this.coffeeMachine.state !== 'idle'
    if (active) {
      const blink = 0.55 + 0.45 * Math.sin(performance.now() * 0.014)
      this.coffeeLedMat.color.setRGB(1 * blink, 0.62 * blink, 0.12 * blink)
      this.coffeeLedMat.emissive.copy(this.coffeeLedMat.color)
    } else {
      this.coffeeLedMat.color.setHex(0x30ff60)
      this.coffeeLedMat.emissive.setHex(0x30ff60)
    }
    return active || prev !== this.coffeeMachine.state
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose()
  }
}

/** ===================== 01 车：流线型司机室（ATP/速度双联仪表盘 + 正前方 350km/h 双轨高速视野）===================== */
export class DriverCab {
  readonly chunk: CarChunk
  private dashCanvas: HTMLCanvasElement
  private dashCtx: CanvasRenderingContext2D
  private dashTex: CanvasTexture
  private lastDashKey = ''
  private disposables: { dispose(): void }[] = []

  constructor(mats: MaterialLibrary) {
    const group = new Group()
    const colliders: AABB[] = []
    const zStart = 34.5
    const zEnd = 39.0
    const len = zEnd - zStart
    const centerZ = (zStart + zEnd) / 2
    const W = CAR.halfW
    const H = CAR.height

    const darkGeos: BufferGeometry[] = []
    const wallGeos: BufferGeometry[] = []
    const metalGeos: BufferGeometry[] = []
    const redGeos: BufferGeometry[] = []
    const glassGeos: BufferGeometry[] = []

    // 地板 + 顶棚
    const floor = new Mesh(
      boxSpecToGeo({ w: W * 2, h: 0.1, d: len, x: 0, y: -0.05, z: centerZ, tint: [0.65, 0.68, 0.72] }),
      mats.floor,
    )
    const ceiling = new Mesh(
      boxSpecToGeo({ w: W * 2, h: 0.1, d: len, x: 0, y: H + 0.05, z: centerZ, tint: [0.82, 0.84, 0.88] }),
      mats.ceiling,
    )
    group.add(floor, ceiling)

    // 侧墙 + 侧三角观察窗 + 倾斜流线前挡风玻璃（正前方视野完全通透，直视 350km/h 铁轨！）
    for (const side of [-1, 1] as const) {
      wallGeos.push(
        boxSpecToGeo({ w: 0.1, h: 0.92, d: len, x: side * (W + 0.05), y: 0.46, z: centerZ }),
        boxSpecToGeo({ w: 0.1, h: 0.42, d: len, x: side * (W + 0.05), y: H - 0.21, z: centerZ }),
        boxSpecToGeo({ w: 0.1, h: 1.0, d: 1.2, x: side * (W + 0.05), y: 1.4, z: 35.1 }),
      )
      darkGeos.push(
        // A 柱流线窗框
        boxSpecToGeo({ w: 0.12, h: 1.45, d: 0.16, x: side * (W - 0.06), y: 1.56, z: 38.45, rx: -0.38, r: 0.02 }),
      )
      glassGeos.push(
        boxSpecToGeo({ w: 0.02, h: 0.98, d: 2.8, x: side * (W + 0.01), y: 1.4, z: 37.1 }),
      )
      colliders.push(makeAabb(side * (W + 0.05), H / 2, centerZ, 0.08, H / 2, len / 2))
    }

    // 倾斜大视野前挡风玻璃 + 车头鼻锥上沿罩
    glassGeos.push(
      boxSpecToGeo({ w: W * 1.92, h: 1.25, d: 0.025, x: 0, y: 1.52, z: 38.55, rx: -0.44 }),
    )
    darkGeos.push(
      boxSpecToGeo({ w: W * 2.04, h: 0.92, d: 0.45, x: 0, y: 0.46, z: 38.82, r: 0.04 }),
      // 环抱式司机操纵台主体
      boxSpecToGeo({ w: 2.88, h: 0.78, d: 0.82, x: 0, y: 0.42, z: 37.95, r: 0.04 }),
      boxSpecToGeo({ w: 2.82, h: 0.26, d: 0.46, x: 0, y: 0.94, z: 38.18, rx: 0.28, r: 0.03 }),
    )
    // 牵引/制动双推杆 + 紧急制动蘑菇红钮
    metalGeos.push(
      cylSpecToGeo({ rt: 0.016, rb: 0.016, h: 0.22, x: -0.42, y: 0.92, z: 37.76, rx: -0.25, segs: 8 }),
      boxSpecToGeo({ w: 0.12, h: 0.034, d: 0.042, x: -0.42, y: 1.03, z: 37.79, r: 0.01 }),
      cylSpecToGeo({ rt: 0.016, rb: 0.016, h: 0.22, x: 0.42, y: 0.92, z: 37.76, rx: -0.2, segs: 8 }),
      boxSpecToGeo({ w: 0.12, h: 0.034, d: 0.042, x: 0.42, y: 1.03, z: 37.79, r: 0.01 }),
    )
    redGeos.push(
      cylSpecToGeo({ rt: 0.042, rb: 0.042, h: 0.055, x: 0.02, y: 0.85, z: 37.72, segs: 10 }),
    )

    // 双司机航空减震座椅（左主驾、右副驾，留出中间观景站位）
    for (const sx of [-0.68, 0.68]) {
      darkGeos.push(
        cylSpecToGeo({ rt: 0.09, rb: 0.12, h: 0.38, x: sx, y: 0.19, z: 36.68, segs: 8 }),
        boxSpecToGeo({ w: 0.48, h: 0.11, d: 0.48, x: sx, y: 0.42, z: 36.68, r: 0.03 }),
        boxSpecToGeo({ w: 0.46, h: 0.68, d: 0.1, x: sx, y: 0.78, z: 36.44, r: 0.03 }),
      )
      colliders.push(makeAabb(sx, 0.55, 36.65, 0.28, 0.55, 0.34))
    }
    // 操纵台与车头碰撞
    colliders.push(makeAabb(0, 0.9, 38.25, W, 0.9, 0.75))

    // ATP / 车速双联发光电子仪表盘（CanvasTexture 实时联动车速）
    const c = document.createElement('canvas')
    c.width = 512
    c.height = 128
    const ctx = c.getContext('2d')
    if (!ctx) throw new Error('Canvas2D 不可用')
    this.dashCanvas = c
    this.dashCtx = ctx
    this.dashTex = new CanvasTexture(c)
    this.dashTex.colorSpace = SRGBColorSpace
    this.dashTex.magFilter = LinearFilter
    const dashMat = new MeshBasicMaterial({ map: this.dashTex })
    this.disposables.push(this.dashTex, dashMat)

    const dashMesh = new Mesh(new PlaneGeometry(1.48, 0.34), dashMat)
    dashMesh.position.set(0, 0.99, 37.94)
    dashMesh.rotation.set(-0.46, Math.PI, 0)

    const glassMesh = new Mesh(mergeBufferGeometries(glassGeos), mats.glass)
    glassMesh.renderOrder = 2

    group.add(
      new Mesh(mergeBufferGeometries(wallGeos), mats.wallUpper),
      new Mesh(mergeBufferGeometries(darkGeos), mats.darkPanel),
      new Mesh(mergeBufferGeometries(metalGeos), mats.metal),
      new Mesh(mergeBufferGeometries(redGeos), mats.safetyRed),
      glassMesh,
      dashMesh,
    )

    this.chunk = {
      id: 'cab',
      carNumber: '01车',
      name: '司机室',
      zMin: 34.5,
      zMax: 39.0,
      group,
      colliders,
    }
    this.updateDashboard(350, '江南新城')
  }

  updateDashboard(speedKmh: number, nextStation: string): void {
    const spd = Math.round(speedKmh)
    const key = `${spd}|${nextStation}`
    if (key === this.lastDashKey) return
    this.lastDashKey = key

    const ctx = this.dashCtx
    const w = this.dashCanvas.width
    const h = this.dashCanvas.height
    ctx.fillStyle = '#070c14'
    ctx.fillRect(0, 0, w, h)

    // 左屏：CTCS-3 ATP 速度弧表
    ctx.strokeStyle = '#1e3a5f'
    ctx.lineWidth = 3
    ctx.strokeRect(8, 8, 236, 112)
    ctx.fillStyle = '#38bdf8'
    ctx.font = 'bold 14px ui-monospace, monospace'
    ctx.fillText('CTCS-3  ATP · 绿灯', 20, 28)
    ctx.fillStyle = '#22c55e'
    ctx.font = 'bold 46px ui-monospace, monospace'
    ctx.fillText(`${String(spd).padStart(3, '0')}`, 22, 86)
    ctx.fillStyle = '#94a3b8'
    ctx.font = '15px ui-monospace, monospace'
    ctx.fillText('km/h', 120, 84)
    // 速度进度条
    ctx.fillStyle = '#1e293b'
    ctx.fillRect(20, 98, 210, 10)
    ctx.fillStyle = spd > 300 ? '#38bdf8' : '#22c55e'
    ctx.fillRect(20, 98, Math.round((Math.min(350, spd) / 350) * 210), 10)

    // 右屏：列车状态与前方车站
    ctx.strokeStyle = '#1e3a5f'
    ctx.strokeRect(268, 8, 236, 112)
    ctx.fillStyle = '#fbbf24'
    ctx.font = 'bold 16px system-ui, "PingFang SC", sans-serif'
    ctx.fillText(`G102 次  前方：${nextStation}`, 280, 34)
    ctx.fillStyle = '#4ade80'
    ctx.font = '14px ui-monospace, monospace'
    ctx.fillText('网压 27.5kV   牵引: 正常', 280, 64)
    ctx.fillStyle = '#93c5fd'
    ctx.fillText('制动缸 0 kPa  轴温: 正常', 280, 94)

    this.dashTex.needsUpdate = true
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose()
  }
}
