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
 * 纯函数：按玩家 Z 坐标与视线方向计算当前所在车厢与需要渲染的车厢掩码（分块裁剪）。
 * 策略：
 * - 当前车厢始终可见
 * - 商务座车（business）与司机室（cab）之间为透明玻璃隔断，始终互见
 * - 传入 lookDirZ（相机朝向 Z 分量）时：凡视线朝向前方风挡（lookDirZ >= 0.04），前方相邻车厢全程可见（从二等座任意排看向商务座绝不悬空透明！）；
 *   凡视线朝向后方风挡（lookDirZ <= -0.04），后方相邻车厢全程可见；且前后远端邻车互斥不并存，严守移动端 <60 Draw Calls 红线！
 * - 未传 lookDirZ 时保持纯距离阈值 preloadMargin 兼容单元测试。
 */
export function computeVisibleCarIndices(
  playerZ: number,
  cars: readonly Pick<CarChunk, 'id' | 'zMin' | 'zMax'>[],
  preloadMargin = 3.5,
  lookDirZ?: number,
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
    const distToCar = playerZ < c.zMin ? c.zMin - playerZ : playerZ > c.zMax ? playerZ - c.zMax : 0
    if (distToCar <= preloadMargin) return true
    if (lookDirZ !== undefined) {
      if (i === currentIdx + 1 && lookDirZ >= 0.04) return true
      if (i === currentIdx - 1 && lookDirZ <= -0.04) return true
    }
    return false
  })
  return { currentIdx, visible }
}

/** 04 车商务座电子门头铭牌与静音尊享信息屏贴图（兼容 Node 测试无 Canvas2D 环境） */
function buildVipPlaqueMaterial(): MeshBasicMaterial {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return new MeshBasicMaterial({ color: 0x1a2436 })
  }
  const c = document.createElement('canvas')
  c.width = 512
  c.height = 96
  const ctx = c.getContext?.('2d')
  if (!ctx) return new MeshBasicMaterial({ color: 0x1a2436 })

  const g = ctx.createLinearGradient(0, 0, 512, 0)
  g.addColorStop(0, '#121924')
  g.addColorStop(0.5, '#1b2638')
  g.addColorStop(1, '#121924')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 512, 96)

  ctx.strokeStyle = '#d4af6a'
  ctx.lineWidth = 4
  ctx.strokeRect(4, 4, 504, 88)

  // 左侧香槟金车厢徽标块
  ctx.fillStyle = '#d4af6a'
  ctx.fillRect(14, 14, 84, 68)
  ctx.fillStyle = '#121822'
  ctx.font = 'bold 34px system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('04', 56, 44)
  ctx.font = 'bold 12px system-ui, sans-serif'
  ctx.fillText('VIP CAR', 56, 70)

  // 主标题与状态信息
  ctx.textAlign = 'left'
  ctx.fillStyle = '#f8eed9'
  ctx.font = 'bold 26px system-ui, "PingFang SC", "Noto Sans SC", sans-serif'
  ctx.fillText('商务座尊享舱   BUSINESS CLASS', 114, 36)
  ctx.fillStyle = '#7dd3fc'
  ctx.font = '16px system-ui, "PingFang SC", sans-serif'
  ctx.fillText('● 静音车厢  ·  1+2 独立全平包厢  ·  祝您尊享旅途', 114, 68)

  const tex = new CanvasTexture(c)
  tex.colorSpace = SRGBColorSpace
  tex.magFilter = LinearFilter
  return new MeshBasicMaterial({ map: tex })
}

/** 通用车厢外壳辅助（地板 + 侧墙 + 全景大窗 + 弧顶合批 + 灯带 + 密封端墙风挡口） */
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
    floorGeos?: BufferGeometry[]
    stripGeos?: BufferGeometry[]
  },
): { group: Group; colliders: AABB[] } {
  const group = new Group()
  const colliders: AABB[] = []
  const W = CAR.halfW
  const H = CAR.height
  const wallT = 0.1
  const winYMid = (CAR.windowY0 + CAR.windowY1) / 2
  const winH = CAR.windowY1 - CAR.windowY0

  // 地板（支持自定义分区礼宾地毯）
  const floorGeos = opts.floorGeos ?? [
    boxSpecToGeo({
      w: W * 2,
      h: 0.1,
      d: halfL * 2,
      x: 0,
      y: -0.05,
      z: centerZ,
      tint: [0.88, 0.88, 0.9],
    }),
  ]
  const floor = new Mesh(mergeBufferGeometries(floorGeos), mats.floor)
  floor.receiveShadow = true

  // 顶棚直接并入 wallGeos（省 1 Draw Call）
  opts.wallGeos.push(
    boxSpecToGeo({ w: W * 2, h: 0.1, d: halfL * 2, x: 0, y: H + 0.05, z: centerZ, tint: [0.98, 0.98, 1.0] }),
    boxSpecToGeo({ w: 1.32, h: 0.03, d: halfL * 2 - 0.6, x: 0, y: H - 0.012, z: centerZ, r: 0.01, tint: [1.02, 1.02, 1.02] }),
  )

  const stripList = opts.stripGeos ?? []
  stripList.push(
    boxSpecToGeo({ w: 0.14, h: 0.026, d: halfL * 2 - 1.2, x: -0.78, y: H - 0.018, z: centerZ, r: 0.01 }),
    boxSpecToGeo({ w: 0.14, h: 0.026, d: halfL * 2 - 1.2, x: 0.78, y: H - 0.018, z: centerZ, r: 0.01 }),
  )
  const strips = new Mesh(mergeBufferGeometries(stripList), mats.stripOn)
  group.add(floor, strips)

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
        boxSpecToGeo({ w: 0.068, h: 0.042, d: bw + 0.04, x: side * (W + 0.002), y: CAR.windowY1 - 0.022, z: bz }),
        boxSpecToGeo({ w: 0.068, h: 0.042, d: bw + 0.04, x: side * (W + 0.002), y: CAR.windowY0 + 0.022, z: bz }),
        boxSpecToGeo({ w: 0.065, h: winH, d: 0.045, x: side * (W + 0.002), y: winYMid, z: b0 + 0.02 }),
        boxSpecToGeo({ w: 0.065, h: winH, d: 0.045, x: side * (W + 0.002), y: winYMid, z: b1 - 0.02 }),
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

  // 前后端墙 + 密封风挡接缝圈
  const ends: [number, boolean][] = [
    [zStart + 0.08, opts.openRear],
    [zEnd - 0.08, opts.openFront],
  ]
  for (const [ez, isOpen] of ends) {
    const dir = ez < centerZ ? -1 : 1
    if (isOpen) {
      const gangHalfW = 0.56
      const sideW = W - gangHalfW
      const lx = -(gangHalfW + sideW / 2)
      const rx = gangHalfW + sideW / 2
      opts.wallGeos.push(
        boxSpecToGeo({ w: sideW, h: H, d: 0.16, x: lx, y: H / 2, z: ez, aoBottom: 0.72 }),
        boxSpecToGeo({ w: sideW, h: H, d: 0.16, x: rx, y: H / 2, z: ez, aoBottom: 0.72 }),
        boxSpecToGeo({ w: gangHalfW * 2, h: H - 2.02, d: 0.16, x: 0, y: (2.02 + H) / 2, z: ez }),
      )
      opts.metalGeos.push(
        boxSpecToGeo({ w: 0.065, h: 2.02, d: 0.22, x: -gangHalfW, y: 1.01, z: ez }),
        boxSpecToGeo({ w: 0.065, h: 2.02, d: 0.22, x: gangHalfW, y: 1.01, z: ez }),
        boxSpecToGeo({ w: gangHalfW * 2 + 0.08, h: 0.065, d: 0.22, x: 0, y: 2.04, z: ez }),
        boxSpecToGeo({ w: gangHalfW * 2 + 0.06, h: 0.016, d: 0.28, x: 0, y: 0.006, z: ez + dir * 0.08 }),
      )
      // 端墙外侧密封橡胶护套，与邻车风挡无缝咬合不漏光
      opts.darkGeos.push(
        boxSpecToGeo({ w: 0.12, h: 2.2, d: 0.26, x: -0.66, y: 1.1, z: ez + dir * 0.1 }),
        boxSpecToGeo({ w: 0.12, h: 2.2, d: 0.26, x: 0.66, y: 1.1, z: ez + dir * 0.1 }),
        boxSpecToGeo({ w: 1.48, h: 0.14, d: 0.26, x: 0, y: 2.16, z: ez + dir * 0.1 }),
      )
      colliders.push(
        makeAabb(lx, H / 2, ez, sideW / 2, H / 2, 0.12),
        makeAabb(rx, H / 2, ez, sideW / 2, H / 2, 0.12),
      )
    } else {
      opts.wallGeos.push(boxSpecToGeo({ w: W * 2, h: H, d: 0.16, x: 0, y: H / 2, z: ez, aoBottom: 0.72 }))
      opts.woodGeos.push(boxSpecToGeo({ w: W * 1.85, h: 0.16, d: 0.03, x: 0, y: 1.15, z: ez + (ez < centerZ ? 0.09 : -0.09) }))
      colliders.push(makeAabb(0, H / 2, ez, W, H / 2, 0.12))
    }
  }

  return { group, colliders }
}

/** 04 车商务座 1+2 布局安全过道中心 X（介于左单人舱 -0.90 与右双人舱 +0.36 之间，净宽 1.26m，兼容 x=0 风挡直行） */
export const BUSINESS_AISLE_X = -0.27

/** ===================== 04 车：CR400BF-Z 智能复兴号旗舰商务座尊享舱（1+2 环抱式私密太空舱包厢）===================== */
export class BusinessCar {
  readonly chunk: CarChunk
  readonly seats: BusinessSeatRef[] = []
  private podShellMesh: InstancedMesh
  private cushionMesh: InstancedMesh
  private backMesh: InstancedMesh
  private legRestMesh: InstancedMesh
  private metalMesh: Mesh
  private glassMesh: Mesh
  private cabBackdropMesh: Mesh
  private dirty = new Set<number>()
  private mTmp = new Matrix4()
  private pos = new Vector3()
  private quat = new Quaternion()
  private scaleOne = new Vector3(1, 1, 1)
  private highlightColor = new Color(1.38, 1.22, 0.92)
  private normalColor = new Color(1, 1, 1)
  private disposables: { dispose(): void }[] = []

  constructor(mats: MaterialLibrary) {
    const centerZ = 23.0
    const halfL = 11.5
    const W = CAR.halfW
    const H = CAR.height
    const wallGeos: BufferGeometry[] = []
    const darkGeos: BufferGeometry[] = []
    const metalGeos: BufferGeometry[] = []
    const woodGeos: BufferGeometry[] = []
    const glassGeos: BufferGeometry[] = []
    const stripGeos: BufferGeometry[] = []

    // 1. 定制商务舱深海蓝灰绒面礼宾地毯 + 过道中央编织迎宾地毯带
    const floorGeos: BufferGeometry[] = [
      // 左单人包厢区深色静音地毯
      boxSpecToGeo({ w: 0.78, h: 0.1, d: halfL * 2, x: -1.26, y: -0.05, z: centerZ, tint: [0.46, 0.5, 0.58] }),
      // 1.22m 宽中央礼宾绒面走道毯（中心 x = -0.27）
      boxSpecToGeo({ w: 1.22, h: 0.102, d: halfL * 2, x: -0.27, y: -0.049, z: centerZ, tint: [0.64, 0.67, 0.75] }),
      // 右双人包厢区深色静音地毯
      boxSpecToGeo({ w: 1.32, h: 0.1, d: halfL * 2, x: 0.99, y: -0.05, z: centerZ, tint: [0.46, 0.5, 0.58] }),
    ]
    // 过道地毯双侧拉丝香槟金属嵌条 + 暖金地脚氛围灯线
    metalGeos.push(
      boxSpecToGeo({ w: 0.022, h: 0.008, d: 20.6, x: -0.88, y: 0.004, z: centerZ }),
      boxSpecToGeo({ w: 0.022, h: 0.008, d: 20.6, x: 0.34, y: 0.004, z: centerZ }),
    )
    stripGeos.push(
      boxSpecToGeo({ w: 0.014, h: 0.01, d: 19.6, x: -0.895, y: 0.008, z: centerZ, tint: [0.95, 0.76, 0.45] }),
      boxSpecToGeo({ w: 0.014, h: 0.01, d: 19.6, x: 0.355, y: 0.008, z: centerZ, tint: [0.95, 0.76, 0.45] }),
    )

    const windowBayZs = [14.6, 17.6, 20.6, 23.6, 26.6, 29.6, 32.2]
    const shell = buildCarShell(centerZ, halfL, mats, {
      openFront: true, // 通往司机室（透明玻璃观景隔断）
      openRear: true, // 通往二等座车
      windowBayZs,
      windowHalfW: 1.04, // 商务座超宽全景落地感大窗
      wallGeos,
      darkGeos,
      metalGeos,
      woodGeos,
      glassGeos,
      floorGeos,
      stripGeos,
    })

    // 2. 智能复兴号标志性胡桃木弧形顶侧服务舱带（取代二等座笨重开放行李架，开阔奢华）+ 顶部柔光格栅灯阵
    for (const side of [-1, 1] as const) {
      woodGeos.push(
        // 窗楣上方流线内弧胡桃木装饰舱顶带
        boxSpecToGeo({
          w: 0.32,
          h: 0.14,
          d: 20.8,
          x: side * (W - 0.14),
          y: H - 0.24,
          z: centerZ,
          rz: side * 0.34,
          r: 0.025,
          aoBottom: 0.8,
        }),
        // 侧墙下半部胡桃木护墙板腰线与宽幅胡桃木茶歇窗台
        boxSpecToGeo({ w: 0.036, h: 0.68, d: 20.8, x: side * (W - 0.012), y: 0.38, z: centerZ, aoBottom: 0.7 }),
        boxSpecToGeo({ w: 0.13, h: 0.042, d: 20.8, x: side * (W - 0.048), y: CAR.windowY0 - 0.01, z: centerZ, r: 0.016 }),
      )
      // 弧顶金属收边装饰亮条与隐藏式暗色空调条形风口
      metalGeos.push(
        boxSpecToGeo({ w: 0.026, h: 0.026, d: 20.8, x: side * (W - 0.28), y: H - 0.2, z: centerZ, r: 0.008 }),
        boxSpecToGeo({ w: 0.024, h: 0.03, d: 20.8, x: side * (W - 0.024), y: 0.72, z: centerZ }),
      )
      darkGeos.push(
        boxSpecToGeo({ w: 0.04, h: 0.02, d: 20.4, x: side * 1.02, y: H - 0.01, z: centerZ }),
      )
      // 全景窗顶部雅致半降百叶遮阳帘盒与窗柱壁灯装饰壁板
      for (let wi = 0; wi < windowBayZs.length; wi++) {
        const bz = windowBayZs[wi]!
        woodGeos.push(
          boxSpecToGeo({ w: 0.05, h: 0.09, d: 2.04, x: side * (W - 0.02), y: CAR.windowY1 - 0.05, z: bz, r: 0.012 }),
        )
        if (wi < windowBayZs.length - 1) {
          const pz = (bz + windowBayZs[wi + 1]!) / 2
          darkGeos.push(boxSpecToGeo({ w: 0.04, h: 0.44, d: 0.16, x: side * (W - 0.015), y: 1.32, z: pz, r: 0.012 }))
          stripGeos.push(
            boxSpecToGeo({ w: 0.046, h: 0.26, d: 0.04, x: side * (W - 0.018), y: 1.32, z: pz, r: 0.01, tint: [1.0, 0.84, 0.58] }),
          )
        }
      }
    }
    // 拱顶中央 5 组现代方格柔光天幕灯板 + 圆形音响阵列
    for (const cz of [15.4, 19.2, 23.0, 26.8, 30.6]) {
      stripGeos.push(
        boxSpecToGeo({ w: 0.72, h: 0.022, d: 1.45, x: 0, y: H - 0.02, z: cz, r: 0.008, tint: [1.0, 0.95, 0.86] }),
      )
      darkGeos.push(
        boxSpecToGeo({ w: 0.8, h: 0.016, d: 1.54, x: 0, y: H - 0.012, z: cz, r: 0.01 }),
        cylSpecToGeo({ rt: 0.068, rb: 0.068, h: 0.018, x: 0, y: H - 0.022, z: cz + 1.9, segs: 10 }),
      )
    }

    // 3. 前后礼宾玄关屏风隔断 + 04车 VIP 发光电子门头屏 + 迎宾茶歇服务吧台柜（过道 x ∈ [-0.90, +0.36] 完全畅通！）
    for (const pz of [12.72, 33.36]) {
      // 左侧窄礼宾隔断（x ∈ [-1.64, -0.92]）与右侧宽礼宾隔断（x ∈ [0.38, 1.64]）
      woodGeos.push(
        boxSpecToGeo({ w: 0.72, h: 1.24, d: 0.12, x: -1.28, y: 0.62, z: pz, r: 0.02, aoBottom: 0.7 }),
        boxSpecToGeo({ w: 1.26, h: 1.24, d: 0.12, x: 1.01, y: 0.62, z: pz, r: 0.02, aoBottom: 0.7 }),
        // 门头横梁胡桃木饰板
        boxSpecToGeo({ w: W * 2 - 0.08, h: 0.34, d: 0.14, x: 0, y: 2.12, z: pz, r: 0.015 }),
      )
      // 隔断上半部通透艺术磨砂玻璃屏风 + 拉丝香槟金属立柱框
      glassGeos.push(
        boxSpecToGeo({ w: 0.64, h: 0.68, d: 0.024, x: -1.28, y: 1.59, z: pz }),
        boxSpecToGeo({ w: 1.16, h: 0.68, d: 0.024, x: 1.01, y: 1.59, z: pz }),
      )
      metalGeos.push(
        boxSpecToGeo({ w: 0.05, h: 1.96, d: 0.14, x: -0.92, y: 0.98, z: pz, r: 0.014 }),
        boxSpecToGeo({ w: 0.05, h: 1.96, d: 0.14, x: 0.38, y: 0.98, z: pz, r: 0.014 }),
      )
      stripGeos.push(
        boxSpecToGeo({ w: 0.018, h: 1.82, d: 0.04, x: -0.89, y: 0.96, z: pz, tint: [1.0, 0.85, 0.55] }),
        boxSpecToGeo({ w: 0.018, h: 1.82, d: 0.04, x: 0.35, y: 0.96, z: pz, tint: [1.0, 0.85, 0.55] }),
      )
      shell.colliders.push(
        makeAabb(-1.28, 0.98, pz, 0.36, 0.98, 0.1),
        makeAabb(1.01, 0.98, pz, 0.63, 0.98, 0.1),
      )
    }

    // 后端右侧（z = 13.28, x = 1.06）VIP 迎宾茶水/香薰礼宾台
    woodGeos.push(
      boxSpecToGeo({ w: 1.08, h: 0.86, d: 0.52, x: 1.05, y: 0.43, z: 13.28, r: 0.025, aoBottom: 0.68 }),
    )
    metalGeos.push(
      boxSpecToGeo({ w: 1.12, h: 0.036, d: 0.56, x: 1.05, y: 0.88, z: 13.28, r: 0.012 }),
      // 迎宾托盘、白瓷茶壶与暖光迎宾台灯座
      boxSpecToGeo({ w: 0.46, h: 0.016, d: 0.28, x: 0.96, y: 0.91, z: 13.28, r: 0.008 }),
      cylSpecToGeo({ rt: 0.055, rb: 0.07, h: 0.16, x: 0.88, y: 0.99, z: 13.28, segs: 10 }),
      cylSpecToGeo({ rt: 0.03, rb: 0.034, h: 0.07, x: 1.05, y: 0.95, z: 13.24, segs: 8 }),
      cylSpecToGeo({ rt: 0.02, rb: 0.05, h: 0.2, x: 1.36, y: 0.99, z: 13.28, segs: 8 }),
    )
    stripGeos.push(
      cylSpecToGeo({ rt: 0.075, rb: 0.1, h: 0.13, x: 1.36, y: 1.13, z: 13.28, segs: 10 }),
    )
    shell.colliders.push(makeAabb(1.05, 0.55, 13.28, 0.58, 0.55, 0.3))

    // 04 车 VIP 门头双面电子屏与铭牌（从 05 车看过来与车内前后均可清晰看到 "04 VIP 商务座尊享舱"）
    const vipPlaqueMat = buildVipPlaqueMaterial()
    this.disposables.push(vipPlaqueMat)
    const plaqueGeos = [
      boxSpecToGeo({ w: 1.34, h: 0.25, d: 0.02, x: -0.25, y: 2.12, z: 12.63 }), // 面向 05 车来客（-Z）
      boxSpecToGeo({ w: 1.34, h: 0.25, d: 0.02, x: -0.25, y: 2.12, z: 12.81, ry: Math.PI }), // 面向 04 车内后视
      boxSpecToGeo({ w: 1.34, h: 0.25, d: 0.02, x: -0.25, y: 2.12, z: 33.27 }), // 面向 04 车内前视
    ]
    const vipPlaqueMesh = new Mesh(mergeBufferGeometries(plaqueGeos), vipPlaqueMat)

    // 商务座前端透明司机室观景隔断（两侧落地透明玻璃）+ 远距裁剪防穿帮深色驾驶舱背板
    glassGeos.push(
      boxSpecToGeo({ w: 0.92, h: 1.68, d: 0.025, x: -1.06, y: 1.24, z: 34.34 }),
      boxSpecToGeo({ w: 0.92, h: 1.68, d: 0.025, x: 1.06, y: 1.24, z: 34.34 }),
    )
    const cabBackMat = new MeshBasicMaterial({ color: 0x161d28 })
    this.disposables.push(cabBackMat)
    this.cabBackdropMesh = new Mesh(
      boxSpecToGeo({ w: W * 2, h: H, d: 0.08, x: 0, y: H / 2, z: 34.52 }),
      cabBackMat,
    )
    this.cabBackdropMesh.visible = true

    // 4. 旗舰双色精雕「鱼骨/环抱太空舱」商务座椅（开启 vertexColors 单批次实现珍珠香槟外壳 + 胡桃木扶手台 + 炭灰吸音内衬 + 触控屏）
    const leatherMat = new MeshStandardMaterial({
      color: 0x7a442a,
      roughness: 0.38,
      metalness: 0.06,
      vertexColors: true,
    })
    const champagneMat = new MeshStandardMaterial({
      color: 0xd9c8ab,
      roughness: 0.3,
      metalness: 0.38,
      vertexColors: true,
    })
    this.disposables.push(leatherMat, champagneMat)

    // 1+2 布局 × 5 排 = 15 座宽体太空舱商务座
    const rowZs = [15.4, 19.2, 23.0, 26.8, 30.6]
    const seatXs = [-1.23, 0.68, 1.3]
    const seatLetters = ['A', 'C', 'F']
    const count = rowZs.length * seatXs.length

    const shellGeo = mergeBufferGeometries([
      // 珍珠香槟高背环抱式外舱壳 + 底座裙边
      boxSpecToGeo({ w: 0.61, h: 1.12, d: 0.13, x: 0, y: 0.58, z: -0.45, r: 0.045, aoBottom: 0.74, tint: [1.02, 0.98, 0.92] }),
      boxSpecToGeo({ w: 0.56, h: 0.2, d: 0.64, x: 0, y: 0.11, z: -0.06, aoBottom: 0.6, tint: [0.42, 0.44, 0.48] }),
      // 炭灰菱格吸音私密内衬背板
      boxSpecToGeo({ w: 0.53, h: 0.98, d: 0.04, x: 0, y: 0.59, z: -0.38, tint: [0.34, 0.36, 0.4] }),
      // 航空头等舱式双侧前伸私密耳翼（坐入包厢即拥有专属半包围侧翼）
      boxSpecToGeo({ w: 0.075, h: 0.44, d: 0.34, x: -0.27, y: 0.92, z: -0.28, r: 0.028, tint: [1.0, 0.96, 0.9] }),
      boxSpecToGeo({ w: 0.075, h: 0.44, d: 0.34, x: 0.27, y: 0.92, z: -0.28, r: 0.028, tint: [1.0, 0.96, 0.9] }),
      // 左右流线瀑布式宽体扶手箱侧围
      boxSpecToGeo({ w: 0.085, h: 0.64, d: 0.88, x: -0.275, y: 0.34, z: -0.02, r: 0.028, aoBottom: 0.72, tint: [0.98, 0.94, 0.88] }),
      boxSpecToGeo({ w: 0.085, h: 0.64, d: 0.88, x: 0.275, y: 0.34, z: -0.02, r: 0.028, aoBottom: 0.72, tint: [0.98, 0.94, 0.88] }),
      // 深胡桃木扶手盖板 + 展开式胡桃木茶歇/笔记本小桌板
      boxSpecToGeo({ w: 0.092, h: 0.032, d: 0.84, x: -0.275, y: 0.67, z: -0.01, tint: [0.38, 0.23, 0.14] }),
      boxSpecToGeo({ w: 0.092, h: 0.032, d: 0.84, x: 0.275, y: 0.67, z: -0.01, tint: [0.38, 0.23, 0.14] }),
      boxSpecToGeo({ w: 0.33, h: 0.028, d: 0.24, x: 0.14, y: 0.715, z: 0.34, r: 0.01, tint: [0.42, 0.26, 0.16] }),
      // 扶手前方无线充电槽、银色金属茶杯托环与发光智能座椅触控面板
      boxSpecToGeo({ w: 0.064, h: 0.012, d: 0.13, x: -0.275, y: 0.69, z: 0.22, tint: [0.22, 0.24, 0.28] }),
      cylSpecToGeo({ rt: 0.034, rb: 0.034, h: 0.016, x: 0.275, y: 0.69, z: 0.14, segs: 8 }),
      boxSpecToGeo({ w: 0.056, h: 0.08, d: 0.12, x: -0.255, y: 0.72, z: 0.04, rz: -0.45, tint: [0.52, 0.92, 1.28] }),
      // 左侧独立银色鹅颈阅读射灯杆与暖白灯头
      cylSpecToGeo({ rt: 0.013, rb: 0.015, h: 0.28, x: -0.245, y: 0.98, z: -0.34, rx: 0.28, segs: 6 }),
      boxSpecToGeo({ w: 0.042, h: 0.034, d: 0.065, x: -0.235, y: 1.11, z: -0.27, rx: 0.45, tint: [1.35, 1.25, 1.05] }),
    ])
    this.podShellMesh = new InstancedMesh(shellGeo, champagneMat, count)

    // 菱格绗缝真皮坐垫 + 两侧大腿包裹侧翼
    const cushionGeo = mergeBufferGeometries([
      boxSpecToGeo({ w: 0.46, h: 0.13, d: 0.56, x: 0, y: 0, z: 0, r: 0.036, aoBottom: 0.76, tint: [1.04, 1.0, 0.96] }),
      boxSpecToGeo({ w: 0.068, h: 0.15, d: 0.53, x: -0.21, y: 0.02, z: -0.01, tint: [0.82, 0.76, 0.72] }),
      boxSpecToGeo({ w: 0.068, h: 0.15, d: 0.53, x: 0.21, y: 0.02, z: -0.01, tint: [0.82, 0.76, 0.72] }),
    ])
    // 分段式人体工学真皮靠背 + 腰托枕 + 侧护翼 + 象牙白刺绣头枕软垫
    const backGeo = mergeBufferGeometries([
      boxSpecToGeo({ w: 0.46, h: 0.78, d: 0.11, x: 0, y: 0.39, z: 0, r: 0.038, aoBottom: 0.8, tint: [1.0, 0.98, 0.95] }),
      boxSpecToGeo({ w: 0.38, h: 0.22, d: 0.045, x: 0, y: 0.22, z: 0.055, tint: [1.08, 1.02, 0.96] }), // 饱满腰托
      boxSpecToGeo({ w: 0.072, h: 0.57, d: 0.13, x: -0.205, y: 0.38, z: 0.025, tint: [0.8, 0.75, 0.72] }),
      boxSpecToGeo({ w: 0.072, h: 0.57, d: 0.13, x: 0.205, y: 0.38, z: 0.025, tint: [0.8, 0.75, 0.72] }),
      boxSpecToGeo({ w: 0.34, h: 0.18, d: 0.075, x: 0, y: 0.73, z: 0.055, r: 0.028, tint: [1.95, 2.08, 2.22] }), // 象牙白头枕软枕
    ])
    // 加厚真皮电动腿托 + 金属翻转脚踏沿
    const legRestGeo = mergeBufferGeometries([
      boxSpecToGeo({ w: 0.45, h: 0.09, d: 0.4, x: 0, y: -0.18, z: 0.16, r: 0.024, tint: [1.0, 0.96, 0.92] }),
      boxSpecToGeo({ w: 0.41, h: 0.035, d: 0.12, x: 0, y: -0.28, z: 0.35, tint: [0.55, 0.58, 0.62] }),
    ])

    this.cushionMesh = new InstancedMesh(cushionGeo, leatherMat, count)
    this.backMesh = new InstancedMesh(backGeo, leatherMat, count)
    this.legRestMesh = new InstancedMesh(legRestGeo, leatherMat, count)
    for (const m of [this.cushionMesh, this.backMesh, this.legRestMesh]) {
      m.instanceMatrix.setUsage(DynamicDrawUsage)
    }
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
      // 1+2 碰撞：中央过道 x ∈ [-0.90, +0.36] 净宽 1.26m 畅通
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

    this.metalMesh = new Mesh(mergeBufferGeometries(metalGeos), mats.metal)
    this.glassMesh = new Mesh(mergeBufferGeometries(glassGeos), mats.glass)
    this.glassMesh.renderOrder = 2
    shell.group.add(
      new Mesh(mergeBufferGeometries(wallGeos), mats.wallUpper),
      new Mesh(mergeBufferGeometries(darkGeos), mats.darkPanel),
      this.metalMesh,
      new Mesh(mergeBufferGeometries(woodGeos), mats.wood),
      vipPlaqueMesh,
      this.cabBackdropMesh,
      this.glassMesh,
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

  /** 当 01 车司机室被激活时自动隐藏远端防漏光背板，直视司机室仪表盘与前方铁轨；01 车裁剪时开启背板防止透出车外天空。 */
  setCabVisible(cabVisible: boolean): void {
    this.cabBackdropMesh.visible = !cabVisible
  }

  /** 远距通过台走廊 LOD：玩家位于 05 车客室（z < 7.0）隔门远望时，保留墙顶/地毯/胡桃木造型/VIP门牌/双色舱壳与真皮靠背，裁剪低矮坐垫/腿托/侧玻璃细件，省 4 Draw Calls。 */
  setDistantLod(distant: boolean): void {
    const showDetail = !distant
    this.cushionMesh.visible = showDetail
    this.legRestMesh.visible = showDetail
    this.glassMesh.visible = showDetail
    this.metalMesh.visible = showDetail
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

    // 地板（顶棚并入 wallGeos 省 1 Draw Call）
    const floor = new Mesh(
      boxSpecToGeo({ w: W * 2, h: 0.1, d: len, x: 0, y: -0.05, z: centerZ, tint: [0.65, 0.68, 0.72] }),
      mats.floor,
    )
    wallGeos.push(
      boxSpecToGeo({ w: W * 2, h: 0.1, d: len, x: 0, y: H + 0.05, z: centerZ, tint: [0.84, 0.86, 0.9] }),
      // 前挡风玻璃上方遮阳楣封板（与顶棚闭合不漏缝）
      boxSpecToGeo({ w: W * 2.04, h: 0.34, d: 0.65, x: 0, y: H - 0.14, z: 38.48 }),
    )
    group.add(floor)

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
      boxSpecToGeo({ w: W * 1.92, h: 1.28, d: 0.025, x: 0, y: 1.52, z: 38.55, rx: -0.44 }),
    )
    darkGeos.push(
      boxSpecToGeo({ w: W * 2.04, h: 0.92, d: 0.45, x: 0, y: 0.46, z: 38.82, r: 0.04 }),
      boxSpecToGeo({ w: W * 1.96, h: 0.16, d: 0.28, x: 0, y: 2.08, z: 38.32, r: 0.02 }),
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
