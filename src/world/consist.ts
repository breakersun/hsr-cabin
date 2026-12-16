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

export interface CustomCarSeatRef {
  index: number
  label: string
  x: number
  z: number
  seatY: number
  seatZOffset: number
  aisleX: number
  standZ: number
  windowSide: -1 | 0 | 1
  initialYaw: number
  initialPitch: number
  altYaw: number
  altPitch: number
}

/** ===================== 06 车：餐车 / 吧台车（胡桃木吧台 + 意式咖啡机 + 可入座观景高脚凳 + 可入座软包卡座）===================== */
export class CafeCar {
  readonly chunk: CarChunk
  readonly coffeeMachine = new BoilerMachine(2.0)
  readonly seats: CustomCarSeatRef[] = []
  private coffeeMesh: Mesh
  private coffeeCup: Mesh
  private coffeeLedMat: MeshStandardMaterial
  private stoolsMesh: InstancedMesh
  private boothSeatsMesh: InstancedMesh
  private highlightColor = new Color(1.45, 1.28, 0.92)
  private normalColor = new Color(1, 1, 1)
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

    // 3. 右侧靠窗观景就餐吧台 + 6 把可入座皮质吧台高脚凳（带低腰托与金属脚踏圈）
    woodGeos.push(
      boxSpecToGeo({ w: 0.46, h: 0.05, d: 6.2, x: 1.38, y: 1.04, z: -20.6, r: 0.016 }),
    )
    metalGeos.push(
      cylSpecToGeo({ rt: 0.03, rb: 0.04, h: 1.02, x: 1.38, y: 0.51, z: -18.2, segs: 8 }),
      cylSpecToGeo({ rt: 0.03, rb: 0.04, h: 1.02, x: 1.38, y: 0.51, z: -20.6, segs: 8 }),
      cylSpecToGeo({ rt: 0.03, rb: 0.04, h: 1.02, x: 1.38, y: 0.51, z: -23.0, segs: 8 }),
    )
    shell.colliders.push(makeAabb(1.38, 0.6, -20.6, 0.28, 0.6, 3.15))

    const cafeSeatMat = new MeshStandardMaterial({
      color: 0x6b422b,
      roughness: 0.44,
      metalness: 0.08,
      vertexColors: true,
    })
    this.disposables.push(cafeSeatMat)

    const stoolGeo = mergeBufferGeometries([
      cylSpecToGeo({ rt: 0.18, rb: 0.17, h: 0.075, x: 0, y: 0.72, z: 0, segs: 12, tint: [1.05, 0.98, 0.92] }),
      boxSpecToGeo({ w: 0.28, h: 0.14, d: 0.055, x: 0, y: 0.82, z: -0.14, r: 0.02, tint: [0.95, 0.88, 0.82] }),
      cylSpecToGeo({ rt: 0.13, rb: 0.13, h: 0.02, x: 0, y: 0.28, z: 0, segs: 10, tint: [1.35, 1.4, 1.48] }),
      cylSpecToGeo({ rt: 0.028, rb: 0.028, h: 0.69, x: 0, y: 0.35, z: 0, segs: 8, tint: [0.55, 0.58, 0.64] }),
      cylSpecToGeo({ rt: 0.16, rb: 0.19, h: 0.025, x: 0, y: 0.015, z: 0, segs: 10, tint: [0.5, 0.53, 0.58] }),
    ])
    const stoolDefs: { x: number; z: number; ry: number; label: string; isWindowBar: boolean }[] = [
      { x: -0.42, z: -18.4, ry: -Math.PI / 2, label: '餐车吧台1号座', isWindowBar: false },
      { x: -0.42, z: -19.6, ry: -Math.PI / 2, label: '餐车吧台2号座', isWindowBar: false },
      { x: -0.42, z: -20.8, ry: -Math.PI / 2, label: '餐车吧台3号座', isWindowBar: false },
      { x: -0.42, z: -22.0, ry: -Math.PI / 2, label: '餐车吧台4号座', isWindowBar: false },
      { x: 0.95, z: -19.2, ry: Math.PI / 2, label: '餐车观景吧台1号座', isWindowBar: true },
      { x: 0.95, z: -21.8, ry: Math.PI / 2, label: '餐车观景吧台2号座', isWindowBar: true },
    ]
    this.stoolsMesh = new InstancedMesh(stoolGeo, cafeSeatMat, stoolDefs.length)
    const m = new Matrix4()
    const q = new Quaternion()
    const p = new Vector3()
    const s = new Vector3(1, 1, 1)
    const axisY = new Vector3(0, 1, 0)
    stoolDefs.forEach((st, i) => {
      q.setFromAxisAngle(axisY, st.ry)
      m.compose(p.set(st.x, 0, st.z), q, s)
      this.stoolsMesh.setMatrixAt(i, m)
      this.stoolsMesh.setColorAt(i, this.normalColor)
      this.seats.push({
        index: i,
        label: st.label,
        x: st.x,
        z: st.z,
        seatY: 1.24,
        seatZOffset: 0,
        aisleX: 0.24,
        standZ: st.z,
        windowSide: 1,
        initialYaw: st.isWindowBar ? -Math.PI * 0.62 : Math.PI * 0.56,
        initialPitch: -0.05,
        altYaw: st.isWindowBar ? Math.PI * 0.52 : -Math.PI * 0.62,
        altPitch: -0.04,
      })
    })
    this.stoolsMesh.instanceMatrix.needsUpdate = true
    if (this.stoolsMesh.instanceColor) this.stoolsMesh.instanceColor.needsUpdate = true

    // 4. 餐车后段双侧 4 组软包高靠背卡座餐桌（共 8 个可入座卡座，z = -27.4, -30.8）
    const boothBenchGeo = mergeBufferGeometries([
      // 底座箱体
      boxSpecToGeo({ w: 0.86, h: 0.32, d: 0.44, x: 0, y: 0.16, z: 0, aoBottom: 0.62, tint: [0.36, 0.38, 0.44] }),
      // 加厚真皮软包坐垫
      boxSpecToGeo({ w: 0.88, h: 0.12, d: 0.48, x: 0, y: 0.38, z: 0.02, r: 0.03, tint: [1.04, 0.96, 0.9] }),
      // 高靠背菱格软包与顶部胡桃木压顶条
      boxSpecToGeo({ w: 0.88, h: 0.58, d: 0.11, x: 0, y: 0.71, z: -0.18, r: 0.025, tint: [0.96, 0.88, 0.82] }),
      boxSpecToGeo({ w: 0.9, h: 0.045, d: 0.13, x: 0, y: 1.02, z: -0.18, tint: [0.56, 0.38, 0.24] }),
    ])
    const boothSpecs: { x: number; z: number; ry: number; tableZ: number; side: -1 | 1; facingFwd: boolean; label: string }[] = []
    const tableZs = [-27.4, -30.8]
    tableZs.forEach((tz, ti) => {
      for (const side of [-1, 1] as const) {
        const tx = side * 1.12
        const sideName = side === -1 ? '左' : '右'
        woodGeos.push(boxSpecToGeo({ w: 0.9, h: 0.046, d: 0.76, x: tx, y: 0.74, z: tz, r: 0.018 }))
        metalGeos.push(
          cylSpecToGeo({ rt: 0.04, rb: 0.05, h: 0.72, x: tx, y: 0.36, z: tz, segs: 8 }),
          boxSpecToGeo({ w: 0.38, h: 0.02, d: 0.38, x: tx, y: 0.01, z: tz }),
        )
        // 餐桌白瓷餐盘与茶杯点缀
        porcelainGeos.push(
          cylSpecToGeo({ rt: 0.032, rb: 0.026, h: 0.085, x: tx + side * 0.2, y: 0.805, z: tz - 0.16, segs: 8 }),
          cylSpecToGeo({ rt: 0.09, rb: 0.07, h: 0.018, x: tx - side * 0.12, y: 0.772, z: tz + 0.12, segs: 10 }),
        )
        shell.colliders.push(makeAabb(tx, 0.55, tz, 0.48, 0.55, 0.92))

        boothSpecs.push(
          {
            x: tx,
            z: tz - 0.62,
            ry: 0, // 局部 +Z 朝向餐桌 (+Z)
            tableZ: tz,
            side,
            facingFwd: true,
            label: `餐车${ti + 1}排${sideName}卡座A`,
          },
          {
            x: tx,
            z: tz + 0.62,
            ry: Math.PI, // 局部 +Z 旋转 180° 朝向餐桌 (-Z)
            tableZ: tz,
            side,
            facingFwd: false,
            label: `餐车${ti + 1}排${sideName}卡座B`,
          },
        )
      }
    })

    this.boothSeatsMesh = new InstancedMesh(boothBenchGeo, cafeSeatMat, boothSpecs.length)
    boothSpecs.forEach((bs, bi) => {
      q.setFromAxisAngle(axisY, bs.ry)
      m.compose(p.set(bs.x, 0, bs.z), q, s)
      this.boothSeatsMesh.setMatrixAt(bi, m)
      this.boothSeatsMesh.setColorAt(bi, this.normalColor)

      const seatIdx = stoolDefs.length + bi
      this.seats.push({
        index: seatIdx,
        label: bs.label,
        x: bs.x,
        z: bs.z,
        seatY: 1.15,
        seatZOffset: bs.facingFwd ? 0.05 : -0.05,
        aisleX: 0,
        standZ: bs.tableZ,
        windowSide: bs.side,
        initialYaw: bs.facingFwd ? Math.PI + bs.side * 0.34 : -bs.side * 0.34,
        initialPitch: -0.06,
        altYaw: bs.facingFwd ? Math.PI + bs.side * 1.06 : -bs.side * 1.06,
        altPitch: -0.03,
      })
    })
    this.boothSeatsMesh.instanceMatrix.needsUpdate = true
    if (this.boothSeatsMesh.instanceColor) this.boothSeatsMesh.instanceColor.needsUpdate = true

    const glassMesh = new Mesh(mergeBufferGeometries(glassGeos), mats.glass)
    glassMesh.renderOrder = 2
    shell.group.add(
      new Mesh(mergeBufferGeometries(wallGeos), mats.wallUpper),
      new Mesh(mergeBufferGeometries(darkGeos), mats.darkPanel),
      new Mesh(mergeBufferGeometries(metalGeos), mats.metal),
      new Mesh(mergeBufferGeometries(woodGeos), mats.wood),
      new Mesh(mergeBufferGeometries(porcelainGeos), mats.porcelain),
      glassMesh,
      this.stoolsMesh,
      this.boothSeatsMesh,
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

  get pickMeshes(): { stools: InstancedMesh; booths: InstancedMesh } {
    return { stools: this.stoolsMesh, booths: this.boothSeatsMesh }
  }

  /** 将高脚凳或卡座的 instanceId 换算为统一的 CafeCar.seats 索引。 */
  seatByPart(part: 'stools' | 'booths', instanceId: number): CustomCarSeatRef | undefined {
    const idx = part === 'stools' ? instanceId : 6 + instanceId
    return this.seats[idx]
  }

  setHighlight(part: 'stools' | 'booths', instanceId: number, on: boolean): void {
    const mesh = part === 'stools' ? this.stoolsMesh : this.boothSeatsMesh
    mesh.setColorAt(instanceId, on ? this.highlightColor : this.normalColor)
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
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

/** 为司机室三联液晶屏裁剪水平 1/3 UV 切片 */
function buildCockpitScreenQuad(
  w: number,
  h: number,
  slot: 0 | 1 | 2,
  x: number,
  y: number,
  z: number,
  tiltYaw: number,
): BufferGeometry {
  const g = new PlaneGeometry(w, h)
  const uv = g.getAttribute('uv')
  if (uv) {
    const u0 = slot / 3
    const span = 1 / 3
    for (let i = 0; i < uv.count; i++) {
      uv.setX(i, u0 + uv.getX(i) * span)
    }
  }
  g.rotateX(-0.46)
  g.rotateY(Math.PI + tiltYaw)
  g.translate(x, y, z)
  return g
}

/** ===================== 01 车：CR400BF-Z 智能复兴号全景驾驶室（三联屏玻璃座舱 + 可入座主/副驾席 + 风笛/司控器/继电器柜）===================== */
export class DriverCab {
  readonly chunk: CarChunk
  readonly seats: CustomCarSeatRef[] = []
  private seatsMesh: InstancedMesh
  private hornMesh: Mesh
  private dashCanvas: HTMLCanvasElement | null = null
  private dashCtx: CanvasRenderingContext2D | null = null
  private dashTex: CanvasTexture | null = null
  private lastDashKey = ''
  private highlightColor = new Color(1.42, 1.28, 0.92)
  private normalColor = new Color(1, 1, 1)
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
    const stripGeos: BufferGeometry[] = []

    // 1. 驾驶室防滑橡胶地板 + 中央踏板防磨垫 + 顶棚柔光灯带与空调出风圆盘
    const floor = new Mesh(
      mergeBufferGeometries([
        boxSpecToGeo({ w: W * 2, h: 0.1, d: len, x: 0, y: -0.05, z: centerZ, tint: [0.54, 0.57, 0.62] }),
        boxSpecToGeo({ w: 1.18, h: 0.104, d: 2.8, x: 0, y: -0.049, z: 36.2, tint: [0.42, 0.45, 0.5] }),
      ]),
      mats.floor,
    )
    wallGeos.push(
      boxSpecToGeo({ w: W * 2, h: 0.1, d: len, x: 0, y: H + 0.05, z: centerZ, tint: [0.86, 0.88, 0.92] }),
      // 前挡风玻璃上方平顺设备眉板（严密闭合不漏天光）
      boxSpecToGeo({ w: W * 2.04, h: 0.24, d: 0.56, x: 0, y: H - 0.11, z: 38.42, aoBottom: 0.86 }),
    )
    stripGeos.push(
      boxSpecToGeo({ w: 0.11, h: 0.022, d: 2.6, x: -0.68, y: H - 0.015, z: 36.4 }),
      boxSpecToGeo({ w: 0.11, h: 0.022, d: 2.6, x: 0.68, y: H - 0.015, z: 36.4 }),
      // 后壁继电器柜状态绿灯条与顶置列调指示灯
      boxSpecToGeo({ w: 0.16, h: 0.024, d: 0.018, x: -1.12, y: 1.62, z: 35.09, tint: [0.35, 1.1, 0.55] }),
      boxSpecToGeo({ w: 0.16, h: 0.024, d: 0.018, x: 1.12, y: 1.62, z: 35.09, tint: [0.35, 1.1, 0.55] }),
      boxSpecToGeo({ w: 0.42, h: 0.032, d: 0.02, x: 0, y: 2.1, z: 38.14, tint: [0.55, 0.9, 1.25] }),
    )
    group.add(floor, new Mesh(mergeBufferGeometries(stripGeos), mats.stripOn))

    // 2. 后壁左右行车安全继电器柜 / ATP 车载信号机柜（夹持中央玻璃门，配备拉手、散热百叶与车载灭火器）
    for (const side of [-1, 1] as const) {
      const cx = side * 1.14
      wallGeos.push(
        boxSpecToGeo({ w: 0.92, h: H - 0.04, d: 0.52, x: cx, y: (H - 0.04) / 2, z: 34.82, aoBottom: 0.7, tint: [0.88, 0.89, 0.91] }),
      )
      darkGeos.push(
        // 电气柜门缝框与下部散热百叶格栅
        boxSpecToGeo({ w: 0.76, h: 1.32, d: 0.02, x: cx, y: 1.26, z: 35.085 }),
        boxSpecToGeo({ w: 0.62, h: 0.28, d: 0.025, x: cx, y: 0.36, z: 35.088 }),
      )
      metalGeos.push(
        boxSpecToGeo({ w: 0.045, h: 0.18, d: 0.035, x: cx - side * 0.28, y: 1.18, z: 35.1 }),
      )
      colliders.push(makeAabb(cx, H / 2, 34.82, 0.46, H / 2, 0.26))
    }
    // 右侧信号柜旁红色干粉灭火器
    redGeos.push(cylSpecToGeo({ rt: 0.072, rb: 0.072, h: 0.44, x: -0.76, y: 0.24, z: 35.16, segs: 10 }))
    metalGeos.push(cylSpecToGeo({ rt: 0.022, rb: 0.03, h: 0.08, x: -0.76, y: 0.49, z: 35.16, segs: 8 }))

    // 3. 侧墙 + 推拉侧观察窗框 + A 柱金属登乘握把 + 侧肘托
    for (const side of [-1, 1] as const) {
      wallGeos.push(
        boxSpecToGeo({ w: 0.1, h: 0.92, d: len, x: side * (W + 0.05), y: 0.46, z: centerZ, aoBottom: 0.72 }),
        boxSpecToGeo({ w: 0.1, h: 0.42, d: len, x: side * (W + 0.05), y: H - 0.21, z: centerZ }),
        boxSpecToGeo({ w: 0.1, h: 1.0, d: 1.2, x: side * (W + 0.05), y: 1.4, z: 35.1 }),
      )
      darkGeos.push(
        // A 柱流线窗框 + 侧观察窗中竖梃 + 软包侧窗肘托
        boxSpecToGeo({ w: 0.13, h: 1.45, d: 0.18, x: side * (W - 0.06), y: 1.56, z: 38.45, rx: -0.38, r: 0.02 }),
        boxSpecToGeo({ w: 0.05, h: 0.98, d: 0.06, x: side * (W - 0.01), y: 1.4, z: 36.9 }),
        boxSpecToGeo({ w: 0.09, h: 0.055, d: 2.6, x: side * (W - 0.03), y: 0.93, z: 37.0, r: 0.018 }),
      )
      metalGeos.push(
        // A 柱登乘竖握把
        cylSpecToGeo({ rt: 0.016, rb: 0.016, h: 0.62, x: side * (W - 0.12), y: 1.36, z: 37.95, rx: -0.36, segs: 8 }),
      )
      glassGeos.push(
        boxSpecToGeo({ w: 0.02, h: 0.98, d: 2.8, x: side * (W + 0.01), y: 1.4, z: 37.1 }),
      )
      colliders.push(makeAabb(side * (W + 0.05), H / 2, centerZ, 0.08, H / 2, len / 2))
    }

    // 4. 倾斜大视野前挡风玻璃 + 顶部半透防眩遮阳挡帘 + 双臂平行雨刮器
    glassGeos.push(
      boxSpecToGeo({ w: W * 1.92, h: 1.28, d: 0.025, x: 0, y: 1.52, z: 38.55, rx: -0.44 }),
      // 顶部下拉半透深色防眩遮阳板（仅遮挡车窗最上沿刺眼天顶光，不挡前方轨道视野）
      boxSpecToGeo({ w: W * 1.76, h: 0.22, d: 0.016, x: 0, y: 1.94, z: 38.31, rx: -0.44 }),
    )
    darkGeos.push(
      boxSpecToGeo({ w: W * 2.04, h: 0.92, d: 0.45, x: 0, y: 0.46, z: 38.82, r: 0.04 }),
      boxSpecToGeo({ w: W * 1.96, h: 0.18, d: 0.32, x: 0, y: 2.08, z: 38.3, r: 0.02 }),
      // 前窗外部双臂平行刮雨器（雨刮支臂 + 刮水胶条）
      boxSpecToGeo({ w: 0.024, h: 0.68, d: 0.024, x: -0.42, y: 1.28, z: 38.69, rx: -0.44, rz: -0.18 }),
      boxSpecToGeo({ w: 0.018, h: 0.64, d: 0.02, x: -0.5, y: 1.42, z: 38.63, rx: -0.44, rz: 0.04 }),
      boxSpecToGeo({ w: 0.024, h: 0.68, d: 0.024, x: 0.42, y: 1.28, z: 38.69, rx: -0.44, rz: -0.18 }),
      boxSpecToGeo({ w: 0.018, h: 0.64, d: 0.02, x: 0.34, y: 1.42, z: 38.63, rx: -0.44, rz: 0.04 }),
    )

    // 5. CR400BF-Z 环抱式三折驾驶操纵台 + 顶部纤薄防眩眉檐（绝不遮挡三联液晶屏！）+ 无人警惕安全脚踏板
    darkGeos.push(
      // 中央操纵台基座 + 左右环抱斜翼台（台面顶高 y = 0.80）
      boxSpecToGeo({ w: 1.56, h: 0.78, d: 0.78, x: 0, y: 0.4, z: 38.04, r: 0.03 }),
      boxSpecToGeo({ w: 0.88, h: 0.78, d: 0.76, x: 1.0, y: 0.4, z: 37.82, ry: -0.32, r: 0.03 }),
      boxSpecToGeo({ w: 0.88, h: 0.78, d: 0.76, x: -1.0, y: 0.4, z: 37.82, ry: 0.32, r: 0.03 }),
      // 三联液晶屏背壳托架（位于屏幕后方 z + 0.045）+ 屏顶纤薄遮光檐（y = 1.14，完全高于屏幕上沿！）
      boxSpecToGeo({ w: 1.72, h: 0.34, d: 0.16, x: 0, y: 0.96, z: 38.04, rx: -0.46, r: 0.02 }),
      boxSpecToGeo({ w: 1.76, h: 0.036, d: 0.24, x: 0, y: 1.14, z: 37.98, rx: 0.08, r: 0.012 }),
      // 地板双侧无人警惕安全脚踏板（Deadman Vigilance Pedal）
      boxSpecToGeo({ w: 0.34, h: 0.06, d: 0.24, x: 0, y: 0.04, z: 37.5, rx: 0.28 }),
      // 右翼 GSM-R 无线调度电话座机与听筒
      boxSpecToGeo({ w: 0.18, h: 0.06, d: 0.22, x: -0.86, y: 0.82, z: 37.62, ry: 0.32, r: 0.01 }),
      boxSpecToGeo({ w: 0.055, h: 0.05, d: 0.2, x: -0.81, y: 0.86, z: 37.62, ry: 0.32, r: 0.014 }),
    )

    // 牵引/制动级位主司控器 T 型手柄（左顺手位 x = +0.38）+ 右制动手柄（x = -0.40）+ 旋钮组 + 保温水杯
    metalGeos.push(
      // 操纵台前沿拉丝铝防撞压条
      boxSpecToGeo({ w: 1.54, h: 0.032, d: 0.04, x: 0, y: 0.8, z: 37.63, r: 0.01 }),
      // 左手牵引/制动级位金属刻度槽板 + T 型主司控器握柄
      boxSpecToGeo({ w: 0.14, h: 0.02, d: 0.22, x: 0.38, y: 0.81, z: 37.69 }),
      cylSpecToGeo({ rt: 0.014, rb: 0.014, h: 0.18, x: 0.38, y: 0.89, z: 37.69, rx: -0.26, segs: 8 }),
      boxSpecToGeo({ w: 0.13, h: 0.036, d: 0.044, x: 0.38, y: 0.98, z: 37.72, r: 0.014 }),
      // 右手制动手柄 + 头灯/雨刮金属旋钮 + 司机不锈钢保温杯
      boxSpecToGeo({ w: 0.13, h: 0.02, d: 0.2, x: -0.4, y: 0.81, z: 37.69 }),
      cylSpecToGeo({ rt: 0.014, rb: 0.014, h: 0.17, x: -0.4, y: 0.88, z: 37.7, rx: -0.18, segs: 8 }),
      boxSpecToGeo({ w: 0.11, h: 0.034, d: 0.042, x: -0.4, y: 0.97, z: 37.72, r: 0.012 }),
      cylSpecToGeo({ rt: 0.02, rb: 0.022, h: 0.025, x: 0.68, y: 0.81, z: 37.64, segs: 8 }),
      cylSpecToGeo({ rt: 0.02, rb: 0.022, h: 0.025, x: 0.76, y: 0.81, z: 37.61, segs: 8 }),
      cylSpecToGeo({ rt: 0.036, rb: 0.032, h: 0.16, x: -1.08, y: 0.87, z: 37.56, segs: 10 }),
      // 紧急制动保护金属护圈
      cylSpecToGeo({ rt: 0.052, rb: 0.054, h: 0.022, x: -0.19, y: 0.81, z: 37.68, segs: 10 }),
    )
    // 红色蘑菇头紧急制动按钮
    redGeos.push(
      cylSpecToGeo({ rt: 0.04, rb: 0.034, h: 0.052, x: -0.19, y: 0.842, z: 37.68, segs: 10 }),
    )

    // 可交互金色风笛鸣笛操纵按钮（置于中央偏左顺手位 x = +0.18，竖屏主驾视角内清晰可见！）
    const hornMat = new MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0xb45309,
      emissiveIntensity: 0.5,
      roughness: 0.25,
      metalness: 0.65,
    })
    this.disposables.push(hornMat)
    const hornGeo = mergeBufferGeometries([
      cylSpecToGeo({ rt: 0.048, rb: 0.052, h: 0.024, x: 0, y: 0.012, z: 0, segs: 10 }),
      cylSpecToGeo({ rt: 0.038, rb: 0.038, h: 0.046, x: 0, y: 0.04, z: 0, segs: 12 }),
    ])
    this.hornMesh = new Mesh(hornGeo, hornMat)
    this.hornMesh.position.set(0.18, 0.8, 37.68)

    // 6. 可入座人体工学气囊减震高背主驾座椅（居中 x=0, z=36.74 黄金视距，竖屏亦可尽览三联屏与前方双轨枕木！）+ 添乘副驾座
    const cabChairMat = new MeshStandardMaterial({
      color: 0x2a323d,
      roughness: 0.45,
      metalness: 0.15,
      vertexColors: true,
    })
    this.disposables.push(cabChairMat)
    const cabChairGeo = mergeBufferGeometries([
      // 落地圆盘底座 + 气囊防震升降液压柱
      cylSpecToGeo({ rt: 0.22, rb: 0.25, h: 0.035, x: 0, y: 0.018, z: 0, segs: 12, tint: [0.6, 0.64, 0.7] }),
      cylSpecToGeo({ rt: 0.075, rb: 0.095, h: 0.4, x: 0, y: 0.22, z: 0, segs: 10, tint: [0.45, 0.48, 0.54] }),
      // 加厚人体工学包裹坐垫
      boxSpecToGeo({ w: 0.5, h: 0.11, d: 0.5, x: 0, y: 0.45, z: 0.02, r: 0.032, tint: [1.08, 1.1, 1.15] }),
      // 分段高靠背 + 腰托 + 一体式航空头枕
      boxSpecToGeo({ w: 0.48, h: 0.66, d: 0.1, x: 0, y: 0.82, z: -0.21, r: 0.032, tint: [1.02, 1.05, 1.1] }),
      boxSpecToGeo({ w: 0.38, h: 0.18, d: 0.035, x: 0, y: 0.68, z: -0.15, tint: [1.18, 1.2, 1.26] }),
      boxSpecToGeo({ w: 0.3, h: 0.2, d: 0.09, x: 0, y: 1.24, z: -0.19, r: 0.026, tint: [1.35, 1.28, 1.16] }),
      // 左右可调折臂扶手
      boxSpecToGeo({ w: 0.06, h: 0.045, d: 0.34, x: -0.27, y: 0.68, z: -0.02, r: 0.015, tint: [0.85, 0.88, 0.92] }),
      boxSpecToGeo({ w: 0.06, h: 0.045, d: 0.34, x: 0.27, y: 0.68, z: -0.02, r: 0.015, tint: [0.85, 0.88, 0.92] }),
      boxSpecToGeo({ w: 0.04, h: 0.2, d: 0.06, x: -0.26, y: 0.56, z: -0.14, tint: [0.6, 0.64, 0.7] }),
      boxSpecToGeo({ w: 0.04, h: 0.2, d: 0.06, x: 0.26, y: 0.56, z: -0.14, tint: [0.6, 0.64, 0.7] }),
    ])

    const cabSeatDefs: {
      x: number
      z: number
      label: string
      windowSide: -1 | 0 | 1
      altYaw: number
    }[] = [
      {
        x: 0,
        z: 36.74,
        label: '司机室中央主驾座',
        windowSide: -1,
        altYaw: Math.PI - 0.68, // 切视角观察左侧并行二线与侧窗
      },
      {
        x: 0.96,
        z: 35.82,
        label: '司机室添乘副驾座',
        windowSide: 1,
        altYaw: Math.PI - 0.78, // 侧看左观察窗
      },
    ]

    this.seatsMesh = new InstancedMesh(cabChairGeo, cabChairMat, cabSeatDefs.length)
    const m = new Matrix4()
    const q = new Quaternion()
    const p = new Vector3()
    const s = new Vector3(1, 1, 1)
    cabSeatDefs.forEach((cs, i) => {
      q.identity()
      m.compose(p.set(cs.x, 0, cs.z), q, s)
      this.seatsMesh.setMatrixAt(i, m)
      this.seatsMesh.setColorAt(i, this.normalColor)
      colliders.push(makeAabb(cs.x, 0.55, cs.z, 0.24, 0.55, 0.24))
      this.seats.push({
        index: i,
        label: cs.label,
        x: cs.x,
        z: cs.z,
        seatY: 1.28,
        seatZOffset: 0.02,
        aisleX: 0,
        standZ: 35.78,
        windowSide: cs.windowSide,
        initialYaw: Math.PI, // 正对车头前挡风玻璃与双线铁轨枕木
        initialPitch: -0.09,
        altYaw: cs.altYaw,
        altPitch: -0.04,
      })
    })
    this.seatsMesh.instanceMatrix.needsUpdate = true
    if (this.seatsMesh.instanceColor) this.seatsMesh.instanceColor.needsUpdate = true

    // 操纵台与车头鼻锥碰撞
    colliders.push(makeAabb(0, 0.9, 38.24, W, 0.9, 0.72))

    // 7. 三联屏玻璃化数字座舱（DMI-1 制动风压屏 + CTCS-3 ATP 圆盘速度主屏 + HMI 编组供电运行屏，紧凑环抱排布，单 Draw Call）
    let dashMat: MeshBasicMaterial
    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      const c = document.createElement('canvas')
      c.width = 768
      c.height = 160
      const ctx = c.getContext?.('2d') ?? null
      if (ctx) {
        this.dashCanvas = c
        this.dashCtx = ctx
        this.dashTex = new CanvasTexture(c)
        this.dashTex.colorSpace = SRGBColorSpace
        this.dashTex.magFilter = LinearFilter
        dashMat = new MeshBasicMaterial({ map: this.dashTex })
        this.disposables.push(this.dashTex, dashMat)
      } else {
        dashMat = new MeshBasicMaterial({ color: 0x0b1628 })
        this.disposables.push(dashMat)
      }
    } else {
      dashMat = new MeshBasicMaterial({ color: 0x0b1628 })
      this.disposables.push(dashMat)
    }

    const dashGeo = mergeBufferGeometries([
      buildCockpitScreenQuad(0.46, 0.27, 0, 0.56, 0.96, 37.82, -0.26), // 左翼 DMI 制动屏
      buildCockpitScreenQuad(0.58, 0.3, 1, 0, 0.97, 37.9, 0), // 中央 CTCS-3 ATP 速度主屏（完全位于遮光罩前方，零遮挡！）
      buildCockpitScreenQuad(0.46, 0.27, 2, -0.56, 0.96, 37.82, 0.26), // 右翼 HMI 编组与车站屏
    ])
    const dashMesh = new Mesh(dashGeo, dashMat)

    const glassMesh = new Mesh(mergeBufferGeometries(glassGeos), mats.glass)
    glassMesh.renderOrder = 2

    group.add(
      new Mesh(mergeBufferGeometries(wallGeos), mats.wallUpper),
      new Mesh(mergeBufferGeometries(darkGeos), mats.darkPanel),
      new Mesh(mergeBufferGeometries(metalGeos), mats.metal),
      new Mesh(mergeBufferGeometries(redGeos), mats.safetyRed),
      glassMesh,
      dashMesh,
      this.seatsMesh,
      this.hornMesh,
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

  get seatsMeshRef(): InstancedMesh {
    return this.seatsMesh
  }

  get hornMeshRef(): Mesh {
    return this.hornMesh
  }

  setHighlight(index: number, on: boolean): void {
    this.seatsMesh.setColorAt(index, on ? this.highlightColor : this.normalColor)
    if (this.seatsMesh.instanceColor) this.seatsMesh.instanceColor.needsUpdate = true
  }

  updateDashboard(speedKmh: number, nextStation: string): void {
    if (!this.dashCtx || !this.dashCanvas || !this.dashTex) return
    const spd = Math.round(speedKmh)
    const key = `${spd}|${nextStation}`
    if (key === this.lastDashKey) return
    this.lastDashKey = key

    const ctx = this.dashCtx
    ctx.fillStyle = '#060b14'
    ctx.fillRect(0, 0, 768, 160)

    // ---- 左屏 (0..256): DMI-1 制动缸 / 总风管气压柱状仪表 ----
    ctx.strokeStyle = '#1e3a5f'
    ctx.lineWidth = 2
    ctx.strokeRect(6, 6, 244, 148)
    ctx.fillStyle = '#38bdf8'
    ctx.font = 'bold 13px ui-monospace, monospace'
    ctx.fillText('DMI-1  制动与风压监控', 16, 24)
    const brakeKpa = spd < 5 ? 260 : spd < 300 ? Math.round(((300 - spd) / 300) * 140) : 0
    const bars: [string, number, number, string][] = [
      ['总风 880', 880, 1000, '#22c55e'],
      ['列车管 600', 600, 700, '#38bdf8'],
      [`制动 ${brakeKpa}`, brakeKpa, 400, '#f59e0b'],
    ]
    bars.forEach(([lbl, val, maxV, col], bi) => {
      const bx = 22 + bi * 74
      ctx.fillStyle = '#162032'
      ctx.fillRect(bx, 38, 24, 82)
      const bh = Math.round(Math.min(1, val / maxV) * 82)
      ctx.fillStyle = col
      ctx.fillRect(bx, 38 + (82 - bh), 24, bh)
      ctx.fillStyle = '#cbd5e1'
      ctx.font = '11px ui-monospace, monospace'
      ctx.fillText(lbl, bx - 6, 138)
    })

    // ---- 中央主屏 (256..512): CTCS-3 ATP 圆形速度弧表 + 指针 + 绿灯信号机 ----
    ctx.strokeStyle = '#2563eb'
    ctx.lineWidth = 2.5
    ctx.strokeRect(262, 6, 244, 148)
    ctx.fillStyle = '#60a5fa'
    ctx.font = 'bold 13px ui-monospace, monospace'
    ctx.fillText('CTCS-3  FULL SUPERVISION', 274, 24)

    // 速度圆弧刻度盘
    const cx = 344
    const cy = 98
    const r = 48
    ctx.strokeStyle = '#1e293b'
    ctx.lineWidth = 8
    ctx.beginPath()
    ctx.arc(cx, cy, r, Math.PI * 0.8, Math.PI * 2.2)
    ctx.stroke()

    const ratio = Math.max(0, Math.min(1, spd / 400))
    const endAng = Math.PI * (0.8 + ratio * 1.4)
    ctx.strokeStyle = spd > 305 ? '#38bdf8' : '#22c55e'
    ctx.lineWidth = 8
    ctx.beginPath()
    ctx.arc(cx, cy, r, Math.PI * 0.8, Math.max(Math.PI * 0.82, endAng))
    ctx.stroke()

    // 速度指针
    ctx.strokeStyle = '#f8fafc'
    ctx.lineWidth = 2.5
    ctx.beginPath()
    ctx.moveTo(cx, cy)
    ctx.lineTo(cx + Math.cos(endAng) * (r - 8), cy + Math.sin(endAng) * (r - 8))
    ctx.stroke()

    // 中央数字车速与 L5 绿灯信号指示
    ctx.fillStyle = '#f8fafc'
    ctx.font = 'bold 34px ui-monospace, monospace'
    ctx.fillText(`${String(spd).padStart(3, '0')}`, 408, 86)
    ctx.fillStyle = '#94a3b8'
    ctx.font = '13px ui-monospace, monospace'
    ctx.fillText('km/h · 限速 350', 406, 106)
    ctx.fillStyle = '#22c55e'
    ctx.beginPath()
    ctx.arc(420, 128, 7, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillText('L5 绿灯 · 风笛就绪', 434, 132)

    // ---- 右屏 (512..768): HMI 8 车编组牵引供电与前方站信息 ----
    ctx.strokeStyle = '#1e3a5f'
    ctx.lineWidth = 2
    ctx.strokeRect(518, 6, 244, 148)
    ctx.fillStyle = '#fbbf24'
    ctx.font = 'bold 15px system-ui, "PingFang SC", sans-serif'
    ctx.fillText(`G102 次 · 前方 ${nextStation}`, 530, 28)
    ctx.fillStyle = '#4ade80'
    ctx.font = '13px ui-monospace, monospace'
    ctx.fillText('接触网 27.5kV / 50Hz  受电弓 ▲', 530, 54)
    ctx.fillStyle = '#93c5fd'
    ctx.fillText('牵引变流: 正常   轴温: 32℃', 530, 78)
    // 8 节编组状态矩阵块
    for (let k = 0; k < 8; k++) {
      ctx.fillStyle = k % 2 === 0 ? '#22c55e' : '#38bdf8'
      ctx.fillRect(530 + k * 27, 98, 22, 18)
      ctx.fillStyle = '#07101d'
      ctx.font = 'bold 11px ui-monospace, monospace'
      ctx.fillText(`0${k + 1}`, 534 + k * 27, 111)
    }
    ctx.fillStyle = '#cbd5e1'
    ctx.font = '11px ui-monospace, monospace'
    ctx.fillText('CR400BF-Z 智能动车组全列联控', 530, 138)

    this.dashTex.needsUpdate = true
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose()
  }
}
