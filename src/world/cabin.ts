/**
 * 车厢外壳与通过台结构搭建：
 * - 分区烘焙 AO 防滑石英地板 + 不锈钢踢脚线与过道压条
 * - 弧面内倾侧顶板过渡 + 空调条形风口 + 双贯通柔光灯带凹槽
 * - 大圆角内外双层车窗框 + 黑色密封胶圈 + 圆角微倾窗台板
 * - 客室隔墙胡桃木腰线 + 车厢号牌 + 动态实时刷新的双端 LED 点阵信息屏
 * - 前后通过台两侧外登车塞拉门（观察窗/扶手/紧急解锁红盒）+ 褶皱风挡 + 邻车连通走廊景深
 */

import {
  CanvasTexture,
  Color,
  Group,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  RepeatWrapping,
  SRGBColorSpace,
} from 'three'
import { makeAabb, type AABB } from '../physics/collision'
import type { MaterialLibrary } from './materials'
import { cylSpecToGeo, mergeBufferGeometries, mergedBoxMesh, boxSpecToGeo, type BoxSpec } from './geo'

export const CAR = {
  halfW: 1.65, // 内壁半宽（内宽 3.3m）
  height: 2.3,
  halfL: 11.5, // 内长 23m
  windowY0: 0.78,
  windowY1: 1.76,
  vestibuleZ: 9.2, // 通过台隔墙 z
  doorHalfW: 0.5, // 门洞半宽（净宽 1.0m）
  doorH: 2.05,
  endZ: 11.4, // 端墙
}

/** 客室全景侧窗 bay 布局（6 扇/侧，每扇对应 2 排座椅，窗帘/阅读灯/窗台共用） */
export const WINDOW_BAYS: { z: number; halfW: number }[] = (() => {
  const bays: { z: number; halfW: number }[] = []
  for (let i = 0; i < 6; i++) bays.push({ z: 7.7 - i * 2.12, halfW: 0.78 }) // 窗净宽 1.56m，窗柱 0.56m
  return bays
})()

export interface ScreenStatus {
  speedKmh: number
  clockText: string
  stationText: string
  biomeText: string
}

export interface CabinParts {
  group: Group
  colliders: AABB[]
  stripsMat: MeshStandardMaterial
  screenMat: MeshStandardMaterial
  glassMat: MeshStandardMaterial
  updateScreen(status: ScreenStatus): void
}

function createScreenController(scale: number): {
  mat: MeshStandardMaterial
  update(s: ScreenStatus): void
} {
  const w = Math.max(512, Math.round(1024 * scale))
  const h = Math.max(48, Math.round(80 * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas2D 不可用')

  const tex = new CanvasTexture(canvas)
  tex.wrapS = RepeatWrapping
  tex.colorSpace = SRGBColorSpace
  tex.magFilter = LinearFilter
  tex.repeat.set(0.55, 1)

  const mat = new MeshStandardMaterial({
    map: tex,
    emissive: 0xffffff,
    emissiveMap: tex,
    emissiveIntensity: 1.1,
    color: 0x090d14,
    roughness: 0.25,
    metalness: 0.2,
  })

  let lastKey = ''
  const bg = new Color(0x080e17)
  const bgHex = `#${bg.getHexString()}`

  const draw = (s: ScreenStatus): void => {
    const spd = Math.round(s.speedKmh)
    const key = `${spd}|${s.clockText}|${s.stationText}|${s.biomeText}`
    if (key === lastKey) return
    lastKey = key

    ctx.fillStyle = bgHex
    ctx.fillRect(0, 0, w, h)

    // 细微 LED 点阵底格线
    ctx.fillStyle = 'rgba(255, 180, 60, 0.05)'
    for (let y = 0; y < h; y += 4) ctx.fillRect(0, y, w, 1)

    // 顶部细金线与底部状态栏
    ctx.fillStyle = '#243a5e'
    ctx.fillRect(0, 0, w, Math.max(3, Math.round(h * 0.06)))

    ctx.textBaseline = 'middle'
    ctx.font = `bold ${Math.round(h * 0.4)}px system-ui, "PingFang SC", "Noto Sans SC", sans-serif`
    ctx.fillStyle = '#ffb538'
    const mainMsg = `G102 次   05车   时间 ${s.clockText}   当前车速 ${spd} km/h   ${s.stationText}   窗外：${s.biomeText}`
    ctx.fillText(mainMsg, 16, h * 0.39)

    ctx.font = `${Math.round(h * 0.24)}px system-ui, "PingFang SC", sans-serif`
    ctx.fillStyle = '#57f287'
    ctx.fillText('● 卫生间：无人', 18, h * 0.79)
    ctx.fillStyle = '#8ec5ff'
    ctx.fillText('车内 24.5℃  ·  禁止吸烟  ·  祝您旅途愉快', w * 0.24, h * 0.79)

    tex.needsUpdate = true
  }

  draw({
    speedKmh: 350,
    clockText: '09:30',
    stationText: '下一站：江南新城',
    biomeText: '江南水乡',
  })

  return { mat, update: draw }
}

/** 车厢隔墙门头编号牌贴图（05 车 二等座车） */
function buildCarPlaqueMaterial(): MeshBasicMaterial {
  const c = document.createElement('canvas')
  c.width = 256
  c.height = 64
  const ctx = c.getContext('2d')
  if (!ctx) throw new Error('Canvas2D 不可用')
  ctx.fillStyle = '#1b2738'
  ctx.fillRect(0, 0, 256, 64)
  ctx.strokeStyle = '#c9a15a'
  ctx.lineWidth = 4
  ctx.strokeRect(3, 3, 250, 58)
  ctx.fillStyle = '#c9a15a'
  ctx.fillRect(10, 10, 58, 44)
  ctx.fillStyle = '#141c28'
  ctx.font = 'bold 28px system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('05', 39, 33)
  ctx.fillStyle = '#f0ece1'
  ctx.font = 'bold 22px system-ui, "PingFang SC", sans-serif'
  ctx.fillText('二等座车  ZE', 158, 33)
  const tex = new CanvasTexture(c)
  tex.colorSpace = SRGBColorSpace
  return new MeshBasicMaterial({ map: tex })
}

export function buildCabin(mats: MaterialLibrary, textureScale: number): CabinParts {
  const group = new Group()
  const colliders: AABB[] = []
  const H = CAR.height
  const W = CAR.halfW
  const L = CAR.halfL

  // ---- 1. 分区烘焙 AO 地板（座椅下方自然压暗，中央过道明亮 + 邻车走廊延伸）----
  const floorSpecs: BoxSpec[] = [
    // 左三连座下方暗部带
    { w: 1.29, h: 0.1, d: L * 2, x: -1.005, y: -0.05, z: 0, tint: [0.68, 0.7, 0.74] },
    // 中央偏右过道明亮带 x ∈ [-0.36, 0.62]
    { w: 0.98, h: 0.1, d: L * 2, x: 0.13, y: -0.05, z: 0, tint: [1.02, 1.02, 1.04] },
    // 右双连座及设施下方暗部带
    { w: 1.03, h: 0.1, d: L * 2, x: 1.135, y: -0.05, z: 0, tint: [0.7, 0.72, 0.76] },
    // 前后邻车风挡外走廊延伸地面（消除端窗外悬空感）
    { w: 2.2, h: 0.1, d: 3.6, x: 0, y: -0.05, z: 13.4, tint: [0.55, 0.56, 0.6] },
    { w: 2.2, h: 0.1, d: 3.6, x: 0, y: -0.05, z: -13.4, tint: [0.55, 0.56, 0.6] },
  ]
  const floor = mergedBoxMesh(floorSpecs, mats.floor)
  floor.receiveShadow = true
  group.add(floor)

  const lowerSpecs: BoxSpec[] = []
  const upperSpecs: BoxSpec[] = []
  const pillarSpecs: BoxSpec[] = []
  const darkSpecs: BoxSpec[] = []
  const glassSpecs: BoxSpec[] = []
  const liverySpecs: BoxSpec[] = []
  const trimSpecs: BoxSpec[] = [] // 金属件：门框/扶手/踢脚线/过道压条
  const woodSpecs: BoxSpec[] = [] // 胡桃木装饰条
  const redSpecs: BoxSpec[] = [] // 紧急解锁盒等安全红件
  const ceilingSpecs: BoxSpec[] = []
  const wallT = 0.1

  // 过道两侧金属嵌条（引导视觉纵深）
  trimSpecs.push(
    { w: 0.018, h: 0.004, d: CAR.vestibuleZ * 2 - 0.2, x: -0.34, y: 0.002, z: 0 },
    { w: 0.018, h: 0.004, d: CAR.vestibuleZ * 2 - 0.2, x: 0.61, y: 0.002, z: 0 },
  )

  const winYMid = (CAR.windowY0 + CAR.windowY1) / 2
  const winH = CAR.windowY1 - CAR.windowY0
  const bayFrontEnd = WINDOW_BAYS[0]!.z + WINDOW_BAYS[0]!.halfW // 8.48
  const bayRearEnd = WINDOW_BAYS[WINDOW_BAYS.length - 1]!.z - WINDOW_BAYS[WINDOW_BAYS.length - 1]!.halfW // -3.68

  // ---- 2. 左右侧墙、圆角双层车窗框、窗台板、弧形内倾顶侧板、外登车塞拉门 ----
  for (const side of [-1, 1] as const) {
    const x = side * (W + wallT / 2)
    // 下墙板（带墙根烘焙 AO）+ 金属踢脚线
    lowerSpecs.push({
      w: wallT,
      h: CAR.windowY0,
      d: L * 2,
      x,
      y: CAR.windowY0 / 2,
      z: 0,
      aoBottom: 0.66,
      aoTop: 1.0,
    })
    trimSpecs.push({
      w: 0.02,
      h: 0.085,
      d: L * 2 - 0.3,
      x: side * (W - 0.005),
      y: 0.043,
      z: 0,
    })

    // 上墙带 + 向内弧形倾角侧顶过渡板（消除方盒子直角天花板！）
    upperSpecs.push(
      {
        w: wallT,
        h: H - CAR.windowY1,
        d: L * 2,
        x,
        y: (CAR.windowY1 + H) / 2,
        z: 0,
        aoBottom: 0.92,
        aoTop: 0.82,
      },
      {
        w: 0.28,
        h: 0.055,
        d: CAR.vestibuleZ * 2 - 0.1,
        x: side * (W - 0.12),
        y: H - 0.12,
        z: 0,
        rz: side * 0.48,
        r: 0.018,
        aoBottom: 0.88,
        aoTop: 0.98,
      },
    )

    // 客室贯通圆角窗台板（浅暖灰 + 微圆角，水杯手机可搁置）
    pillarSpecs.push({
      w: 0.095,
      h: 0.036,
      d: bayFrontEnd - bayRearEnd + 0.36,
      x: side * (W - 0.03),
      y: CAR.windowY0 - 0.012,
      z: (bayFrontEnd + bayRearEnd) / 2,
      r: 0.015,
      aoBottom: 0.78,
      aoTop: 1.04,
    })

    // 前隔墙到第 1 扇窗之间的实墙
    pillarSpecs.push({
      w: wallT,
      h: winH,
      d: CAR.vestibuleZ - bayFrontEnd,
      x,
      y: winYMid,
      z: (CAR.vestibuleZ + bayFrontEnd) / 2,
      aoBottom: 0.92,
      aoTop: 0.95,
    })

    // 6 扇大圆角动车侧窗
    WINDOW_BAYS.forEach((bay, idx) => {
      const z0 = bay.z + bay.halfW
      const z1 = bay.z - bay.halfW
      const nextBay = WINDOW_BAYS[idx + 1]
      if (nextBay) {
        const gapEnd = nextBay.z + nextBay.halfW
        // 窗间立柱（内侧带圆角装饰护板）
        pillarSpecs.push(
          { w: wallT, h: winH, d: z1 - gapEnd, x, y: winYMid, z: (z1 + gapEnd) / 2 },
          {
            w: 0.045,
            h: winH + 0.04,
            d: z1 - gapEnd - 0.04,
            x: side * (W - 0.012),
            y: winYMid,
            z: (z1 + gapEnd) / 2,
            r: 0.016,
            aoBottom: 0.9,
            aoTop: 0.96,
          },
        )
      }

      // 双层圆角内窗框（浅色外护圈 + 黑色橡胶密封内框 + 四角圆弧斜块）
      const bw = bay.halfW * 2
      pillarSpecs.push(
        { w: 0.05, h: 0.055, d: bw + 0.08, x: side * (W - 0.012), y: CAR.windowY1 - 0.015, z: bay.z, r: 0.016 },
        { w: 0.05, h: 0.045, d: bw + 0.08, x: side * (W - 0.012), y: CAR.windowY0 + 0.015, z: bay.z, r: 0.014 },
      )
      darkSpecs.push(
        { w: 0.065, h: 0.038, d: bw + 0.02, x: side * (W + 0.004), y: CAR.windowY1 - 0.032, z: bay.z, r: 0.01 },
        { w: 0.065, h: 0.038, d: bw + 0.02, x: side * (W + 0.004), y: CAR.windowY0 + 0.032, z: bay.z, r: 0.01 },
        { w: 0.065, h: winH - 0.04, d: 0.042, x: side * (W + 0.004), y: winYMid, z: z0 - 0.015, r: 0.01 },
        { w: 0.065, h: winH - 0.04, d: 0.042, x: side * (W + 0.004), y: winYMid, z: z1 + 0.015, r: 0.01 },
      )
      // 圆角过渡角块（让矩形车窗四角呈现动车标准圆弧感）
      for (const cz of [z0 - 0.055, z1 + 0.055]) {
        for (const cy of [CAR.windowY1 - 0.065, CAR.windowY0 + 0.065]) {
          darkSpecs.push({
            w: 0.062,
            h: 0.09,
            d: 0.09,
            x: side * (W + 0.003),
            y: cy,
            z: cz,
            rx: Math.PI / 4,
          })
        }
      }

      glassSpecs.push({
        w: 0.018,
        h: winH - 0.06,
        d: bw - 0.04,
        x: side * (W + 0.018),
        y: winYMid,
        z: bay.z,
      })
    })

    // 第 6 扇窗之后（z = -3.68 到 -9.2 服务设施区）实墙封闭
    pillarSpecs.push({
      w: wallT,
      h: winH,
      d: bayRearEnd - -CAR.vestibuleZ,
      x,
      y: winYMid,
      z: (bayRearEnd - CAR.vestibuleZ) / 2,
      aoBottom: 0.9,
      aoTop: 0.95,
    })

    // 前后通过台两侧：外侧上下客塞拉门（Plug-Sliding Boarding Doors）内造型
    for (const end of [-1, 1] as const) {
      const vz = end * 10.32
      // 塞拉门两侧墙体
      pillarSpecs.push(
        { w: wallT, h: winH, d: 0.56, x, y: winYMid, z: end * 9.48 },
        { w: wallT, h: winH, d: 0.52, x, y: winYMid, z: end * 11.14 },
        // 塞拉门门扇内板（带观察窗留空）
        { w: 0.06, h: 0.36, d: 1.08, x: side * (W + 0.03), y: 1.9, z: vz, r: 0.015 },
        { w: 0.06, h: 0.88, d: 1.08, x: side * (W + 0.03), y: 0.52, z: vz, r: 0.015, aoBottom: 0.72 },
        { w: 0.06, h: 0.76, d: 0.26, x: side * (W + 0.03), y: 1.34, z: vz - 0.41 },
        { w: 0.06, h: 0.76, d: 0.26, x: side * (W + 0.03), y: 1.34, z: vz + 0.41 },
      )
      // 塞拉门深色门框密封胶圈 + 底部防滑门槛
      darkSpecs.push(
        { w: 0.05, h: 2.04, d: 0.04, x: side * (W - 0.005), y: 1.02, z: vz - 0.56 },
        { w: 0.05, h: 2.04, d: 0.04, x: side * (W - 0.005), y: 1.02, z: vz + 0.56 },
        { w: 0.05, h: 0.04, d: 1.16, x: side * (W - 0.005), y: 2.04, z: vz },
        { w: 0.12, h: 0.016, d: 1.12, x: side * (W - 0.04), y: 0.008, z: vz },
      )
      // 塞拉门圆角观察窗玻璃
      glassSpecs.push({ w: 0.02, h: 0.72, d: 0.56, x: side * (W + 0.03), y: 1.34, z: vz })
      // 登车不锈钢竖扶手杆 × 2 + 紧急解锁红盒
      trimSpecs.push(
        { w: 0.036, h: 1.12, d: 0.036, x: side * (W - 0.06), y: 1.1, z: vz - 0.62, r: 0.014 },
        { w: 0.036, h: 1.12, d: 0.036, x: side * (W - 0.06), y: 1.1, z: vz + 0.62, r: 0.014 },
      )
      redSpecs.push({
        w: 0.045,
        h: 0.16,
        d: 0.12,
        x: side * (W - 0.02),
        y: 1.56,
        z: vz + end * 0.66,
        r: 0.012,
      })
    }

    // 外侧金红飘带：严格置于窗台下沿（y < 0.76）与窗楣上沿（y > 1.78），绝不遮挡车窗观景视野！
    liverySpecs.push(
      { w: 0.02, h: 0.24, d: L * 2 + 7.0, x: side * (W + 0.11), y: 0.63, z: 0 },
      { w: 0.02, h: 0.16, d: L * 2 + 7.0, x: side * (W + 0.11), y: 1.87, z: 0 },
    )
    colliders.push(makeAabb(side * (W + wallT / 2), H / 2, 0, wallT / 2, H / 2, L))
  }

  // ---- 3. 前后端墙 + 橡胶褶皱风挡 + 邻车走廊景深（零额外 Draw Call！）----
  const exitSignGeoList = []
  for (const end of [-1, 1] as const) {
    const z = end * CAR.endZ
    const sideW = W - 0.48
    // 端墙留出中央 0.96m 风挡连通门窗洞
    upperSpecs.push(
      { w: sideW, h: H, d: 0.12, x: -(0.48 + sideW / 2), y: H / 2, z, aoBottom: 0.72, aoTop: 0.88 },
      { w: sideW, h: H, d: 0.12, x: 0.48 + sideW / 2, y: H / 2, z, aoBottom: 0.72, aoTop: 0.88 },
      { w: 0.96, h: H - 2.02, d: 0.12, x: 0, y: (2.02 + H) / 2, z },
    )
    colliders.push(makeAabb(0, H / 2, z, W, H / 2, 0.1))

    // 端门不锈钢框 + 透明端门玻璃
    trimSpecs.push(
      { w: 0.06, h: 2.02, d: 0.14, x: -0.48, y: 1.01, z },
      { w: 0.06, h: 2.02, d: 0.14, x: 0.48, y: 1.01, z },
      { w: 1.02, h: 0.06, d: 0.14, x: 0, y: 2.04, z },
    )
    glassSpecs.push({ w: 0.88, h: 1.38, d: 0.02, x: 0, y: 1.26, z: z + end * 0.02 })
    lowerSpecs.push({ w: 0.88, h: 0.56, d: 0.04, x: 0, y: 0.28, z: z + end * 0.02, aoBottom: 0.7 })

    // 5 道风挡橡胶波纹褶皱环（透过端门玻璃极具真实铁路连接处质感）
    for (let k = 0; k < 5; k++) {
      const bz = z + end * (0.22 + k * 0.22)
      darkSpecs.push(
        { w: 0.14, h: 2.15, d: 0.12, x: -0.68, y: 1.07, z: bz, r: 0.03 },
        { w: 0.14, h: 2.15, d: 0.12, x: 0.68, y: 1.07, z: bz, r: 0.03 },
        { w: 1.5, h: 0.12, d: 0.12, x: 0, y: 2.16, z: bz, r: 0.03 },
      )
    }

    // 邻车车厢走廊可见内壁 stub（z = ±12.6..±15.0）
    const nz = z + end * 2.4
    upperSpecs.push(
      { w: 0.1, h: H, d: 2.6, x: -1.15, y: H / 2, z: nz, tint: [0.78, 0.78, 0.8] },
      { w: 0.1, h: H, d: 2.6, x: 1.15, y: H / 2, z: nz, tint: [0.78, 0.78, 0.8] },
      { w: 2.3, h: H, d: 0.1, x: 0, y: H / 2, z: z + end * 3.7, tint: [0.68, 0.68, 0.72] },
    )
    ceilingSpecs.push({ w: 2.4, h: 0.1, d: 2.6, x: 0, y: H + 0.04, z: nz })

    // 绿色安全出口发光牌
    exitSignGeoList.push(boxSpecToGeo({ w: 0.34, h: 0.09, d: 0.03, x: 0, y: 2.14, z: z - end * 0.07, r: 0.01 }))
  }
  const exitMat = new MeshBasicMaterial({ color: 0x26d06c })
  group.add(new Mesh(mergeBufferGeometries(exitSignGeoList), exitMat))

  // ---- 4. 客室前后通过台隔墙（胡桃木装饰腰带 + 不锈钢拉丝门套 + 车厢铭牌）----
  const plaqueGeoList = []
  for (const end of [-1, 1] as const) {
    const z = end * CAR.vestibuleZ
    const sidePieceW = W - CAR.doorHalfW
    const lx = -(CAR.doorHalfW + sidePieceW / 2)
    const rx = CAR.doorHalfW + sidePieceW / 2
    upperSpecs.push(
      { w: sidePieceW, h: H, d: 0.14, x: lx, y: H / 2, z, aoBottom: 0.72, aoTop: 0.88 },
      { w: sidePieceW, h: H, d: 0.14, x: rx, y: H / 2, z, aoBottom: 0.72, aoTop: 0.88 },
      { w: CAR.doorHalfW * 2, h: H - CAR.doorH, d: 0.14, x: 0, y: (CAR.doorH + H) / 2, z, aoTop: 0.88 },
    )
    // 隔墙胡桃木雅致横饰带（面向客室一侧）
    const faceZ = z - end * 0.075
    woodSpecs.push(
      { w: sidePieceW - 0.08, h: 0.14, d: 0.022, x: lx, y: 1.12, z: faceZ, r: 0.008 },
      { w: sidePieceW - 0.08, h: 0.14, d: 0.022, x: rx, y: 1.12, z: faceZ, r: 0.008 },
    )
    // 圆角拉丝不锈钢门套
    trimSpecs.push(
      { w: 0.075, h: CAR.doorH, d: 0.2, x: -CAR.doorHalfW - 0.038, y: CAR.doorH / 2, z, r: 0.016 },
      { w: 0.075, h: CAR.doorH, d: 0.2, x: CAR.doorHalfW + 0.038, y: CAR.doorH / 2, z, r: 0.016 },
      { w: CAR.doorHalfW * 2 + 0.16, h: 0.075, d: 0.2, x: 0, y: CAR.doorH + 0.038, z, r: 0.016 },
    )
    // 05 车二等座铭牌（隔墙右侧）
    plaqueGeoList.push(
      boxSpecToGeo({
        w: 0.36,
        h: 0.09,
        d: 0.016,
        x: end === 1 ? 0.92 : -0.92,
        y: 1.56,
        z: faceZ - end * 0.005,
        ry: end === 1 ? Math.PI : 0,
      }),
    )

    colliders.push(
      makeAabb(lx, H / 2, z, sidePieceW / 2, H / 2, 0.09),
      makeAabb(rx, H / 2, z, sidePieceW / 2, H / 2, 0.09),
      makeAabb(0, (CAR.doorH + H) / 2, z, CAR.doorHalfW, (H - CAR.doorH) / 2, 0.09),
    )
  }
  group.add(new Mesh(mergeBufferGeometries(plaqueGeoList), buildCarPlaqueMaterial()))

  // ---- 5. 拱形层次顶棚 + 双柔光灯带 + 黑色条形空调风口 + 顶置烟感/广播扬声器 ----
  ceilingSpecs.push(
    // 顶棚主平板
    { w: W * 2, h: 0.1, d: L * 2, x: 0, y: H + 0.05, z: 0, tint: [0.96, 0.96, 0.98] },
    // 中央平顶装饰浮板（两侧微凹形成立体灯槽）
    { w: 1.32, h: 0.032, d: CAR.vestibuleZ * 2 - 0.4, x: 0, y: H - 0.012, z: 0, r: 0.01, aoBottom: 1.0, aoTop: 0.9 },
  )
  const stripOnSpecs: BoxSpec[] = []
  for (const sx of [-0.78, 0.78]) {
    stripOnSpecs.push({ w: 0.14, h: 0.028, d: 18.0, x: sx, y: H - 0.018, z: 0, r: 0.01 })
    // 黑色条形空调出风口细槽
    darkSpecs.push({ w: 0.036, h: 0.018, d: 17.8, x: sx * 1.24, y: H - 0.01, z: 0 })
  }
  // 顶置圆形广播喇叭与烟感器（沿中轴均匀排布）
  const ceilingFixtureGeos = []
  for (let fz = -7.5; fz <= 7.5; fz += 3.0) {
    ceilingFixtureGeos.push(cylSpecToGeo({ rt: 0.075, rb: 0.075, h: 0.018, x: 0, y: H - 0.026, z: fz, segs: 12 }))
  }

  const stripDimSpecs: BoxSpec[] = [
    { w: 1.15, h: 0.028, d: 0.18, x: 0, y: H - 0.018, z: 10.3, r: 0.01 },
    { w: 1.15, h: 0.028, d: 0.18, x: 0, y: H - 0.018, z: -10.3, r: 0.01 },
    // 邻车走廊弱顶灯（端窗远景亮点）
    { w: 0.7, h: 0.025, d: 1.8, x: 0, y: H - 0.02, z: 13.4 },
    { w: 0.7, h: 0.025, d: 1.8, x: 0, y: H - 0.02, z: -13.4 },
  ]

  // ---- 6. 双端 LED 点阵电子信息屏（带黑色金属外框罩）----
  const screenCtrl = createScreenController(textureScale)
  const screenSpecs: BoxSpec[] = [
    { w: 1.46, h: 0.22, d: 0.025, x: 0, y: 2.13, z: -CAR.vestibuleZ + 0.095 },
    { w: 1.46, h: 0.22, d: 0.025, x: 0, y: 2.13, z: CAR.vestibuleZ - 0.095, ry: Math.PI },
  ]
  darkSpecs.push(
    { w: 1.54, h: 0.28, d: 0.05, x: 0, y: 2.13, z: -CAR.vestibuleZ + 0.075, r: 0.015 },
    { w: 1.54, h: 0.28, d: 0.05, x: 0, y: 2.13, z: CAR.vestibuleZ - 0.075, r: 0.015 },
  )

  // 通过台壁挂乘务员折叠座
  for (const end of [-1, 1] as const) {
    trimSpecs.push(
      { w: 0.08, h: 0.42, d: 0.36, x: -1.55, y: 0.62, z: end * 11.08, r: 0.015 },
      { w: 0.08, h: 0.42, d: 0.36, x: 1.55, y: 0.62, z: end * 11.08, r: 0.015 },
    )
  }

  // ---- 7. 按材质分组一次性合批（严控 Draw Calls）----
  const lower = mergedBoxMesh(lowerSpecs, mats.wallLower)
  const upper = mergedBoxMesh(upperSpecs, mats.wallUpper)
  const pillars = mergedBoxMesh(pillarSpecs, mats.pillar)
  const darkGeos = [...darkSpecs.map(boxSpecToGeo), ...ceilingFixtureGeos]
  const dark = new Mesh(mergeBufferGeometries(darkGeos), mats.darkPanel)
  const trims = mergedBoxMesh(trimSpecs, mats.metal)
  const woods = mergedBoxMesh(woodSpecs, mats.wood)
  const reds = mergedBoxMesh(redSpecs, mats.safetyRed)
  const glass = mergedBoxMesh(glassSpecs, mats.glass)
  glass.renderOrder = 2
  const ceiling = mergedBoxMesh(ceilingSpecs, mats.ceiling)
  const livery = mergedBoxMesh(liverySpecs, mats.livery)
  const stripsMat = mats.stripOn
  const stripOn = mergedBoxMesh(stripOnSpecs, stripsMat)
  const stripDim = mergedBoxMesh(stripDimSpecs, mats.stripDim)
  const screens = mergedBoxMesh(screenSpecs, screenCtrl.mat)

  for (const m of [lower, upper, pillars, dark, ceiling, trims, woods]) m.receiveShadow = true
  group.add(lower, upper, pillars, dark, trims, woods, reds, glass, ceiling, livery, stripOn, stripDim, screens)

  return {
    group,
    colliders,
    stripsMat,
    screenMat: screenCtrl.mat,
    glassMat: mats.glass,
    updateScreen: screenCtrl.update,
  }
}
