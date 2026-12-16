/**
 * 客室内饰与端部服务设施全配置（全静态同材质严格合批，单帧仅 ~12 Draw Calls）：
 * - 开放式铝合金行李架 + 底部电子座位号指示灯条 + 17 只圆角拉杆箱共享单一 InstancedMesh
 * - 下拉式编织遮阳帘（12 扇）+ 行李架下沿阅读射灯（光盘 + 按需激活体积光锥）
 * - 窗柱折叠衣帽钩、红色安全锤、窗台旅客随身微道具（保温杯/茶杯/手机/读物）全部并入共享静态批次
 * - 后部服务设施区（z ∈ [-9.0, -3.7]）：三层大件行李柜、98℃电茶炉（透明纸杯筒/接水蒸汽动画）、双口分类垃圾柜、背光大镜面盥洗台、卫生间包间外壁、双瓶灭火器箱
 */

import {
  AdditiveBlending,
  BoxGeometry,
  type BufferGeometry,
  CanvasTexture,
  Clock,
  Color,
  ConeGeometry,
  CylinderGeometry,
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
  RepeatWrapping,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  Vector3,
} from 'three'
import { makeAabb, type AABB } from '../physics/collision'
import { BoilerMachine, CurtainMachine, LuggageSlotMachine, WcDoorMachine } from '../interaction/machines'
import { WINDOW_BAYS } from './cabin'
import type { MaterialLibrary } from './materials'
import {
  boxSpecToGeo,
  cylSpecToGeo,
  mergeBufferGeometries,
  roundedBoxGeometry,
  type BoxSpec,
  type SharedStaticBuckets,
} from './geo'

export interface CurtainRef {
  index: number
  side: -1 | 1
  z: number
  machine: CurtainMachine
}

export interface LampRef {
  index: number
  side: -1 | 1
  z: number
  on: boolean
}

export interface LuggageSlotRef {
  index: number
  bagInstanceId: number
  side: -1 | 1
  z: number
  label: string
  hex: number
  machine: LuggageSlotMachine
}

const DEG = Math.PI / 180
const AXIS_Y = new Vector3(0, 1, 0)

function steamTexture(): CanvasTexture {
  const c = document.createElement('canvas')
  c.width = 64
  c.height = 64
  const ctx = c.getContext('2d')
  if (!ctx) throw new Error('Canvas2D 不可用')
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30)
  g.addColorStop(0, 'rgba(255,255,255,0.88)')
  g.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 64, 64)
  const tex = new CanvasTexture(c)
  tex.magFilter = LinearFilter
  return tex
}

/** 行李架外沿电子座位号指示条贴图 */
function seatStripTexture(): CanvasTexture {
  const c = document.createElement('canvas')
  c.width = 512
  c.height = 32
  const ctx = c.getContext('2d')
  if (!ctx) throw new Error('Canvas2D 不可用')
  ctx.fillStyle = '#141920'
  ctx.fillRect(0, 0, 512, 32)
  ctx.fillStyle = '#2d3746'
  ctx.fillRect(0, 0, 512, 2)
  ctx.fillRect(0, 30, 512, 2)

  ctx.font = 'bold 14px ui-monospace, system-ui, sans-serif'
  ctx.textBaseline = 'middle'
  const labels = ['01 A B C', '02 A B C', '03 D F', '04 A B C']
  for (let i = 0; i < 4; i++) {
    const x0 = i * 128 + 14
    ctx.fillStyle = '#e5dfd3'
    ctx.fillText(labels[i] ?? 'A B C', x0, 16)
    const dots = [i % 2 === 0 ? '#36e86c' : '#ff9f2e', '#36e86c', '#ff5242']
    dots.forEach((col, d) => {
      ctx.fillStyle = col
      ctx.beginPath()
      ctx.arc(x0 + 78 + d * 12, 16, 3.2, 0, Math.PI * 2)
      ctx.fill()
    })
  }
  const tex = new CanvasTexture(c)
  tex.wrapS = RepeatWrapping
  tex.repeat.set(3, 1)
  tex.colorSpace = SRGBColorSpace
  return tex
}

/** 三合一服务区标识图集（水平三等分：0..1/3 电茶炉 98℃、1/3..2/3 分类垃圾、2/3..1 WC 无人），单 Draw Call 渲染全部标牌 */
function buildServiceSignAtlas(): MeshBasicMaterial {
  const c = document.createElement('canvas')
  c.width = 768
  c.height = 128
  const ctx = c.getContext('2d')
  if (!ctx) throw new Error('Canvas2D 不可用')

  // Tile 0 (0..256): 98℃ 电茶炉面板
  ctx.fillStyle = '#1b2028'
  ctx.fillRect(0, 0, 256, 128)
  ctx.fillStyle = '#0a1014'
  ctx.fillRect(20, 18, 110, 44)
  ctx.fillStyle = '#ff4b3a'
  ctx.font = 'bold 30px ui-monospace, monospace'
  ctx.fillText('98 ℃', 34, 50)
  ctx.fillStyle = '#e8b328'
  ctx.fillRect(20, 74, 216, 38)
  ctx.fillStyle = '#1a1a1a'
  ctx.font = 'bold 18px system-ui, "PingFang SC", sans-serif'
  ctx.fillText('⚠ 当心烫伤 · 按键取水', 34, 99)

  // Tile 1 (256..512): 分类垃圾标识
  ctx.save()
  ctx.translate(256, 0)
  ctx.fillStyle = '#242a32'
  ctx.fillRect(0, 0, 256, 128)
  ctx.fillStyle = '#2563eb'
  ctx.fillRect(14, 18, 106, 92)
  ctx.fillStyle = '#4b5563'
  ctx.fillRect(136, 18, 106, 92)
  ctx.fillStyle = '#f8fafc'
  ctx.font = 'bold 20px system-ui, "PingFang SC", sans-serif'
  ctx.textAlign = 'center'
  ctx.fillText('可回收物', 67, 62)
  ctx.fillText('其他垃圾', 189, 62)
  ctx.font = '12px system-ui, sans-serif'
  ctx.fillText('RECYCLABLE', 67, 88)
  ctx.fillText('RESIDUAL', 189, 88)
  ctx.restore()

  // Tile 2 (512..768): WC 卫生间指示牌
  ctx.save()
  ctx.translate(512, 0)
  ctx.fillStyle = '#131b24'
  ctx.fillRect(0, 0, 256, 128)
  ctx.strokeStyle = '#c9a15a'
  ctx.lineWidth = 4
  ctx.strokeRect(4, 4, 248, 120)
  ctx.fillStyle = '#2ee878'
  ctx.beginPath()
  ctx.arc(44, 64, 16, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = '#f2efe8'
  ctx.font = 'bold 30px system-ui, "PingFang SC", sans-serif'
  ctx.fillText('WC 卫生间', 74, 62)
  ctx.fillStyle = '#9aa8b8'
  ctx.font = '16px system-ui, sans-serif'
  ctx.fillText('点击推门进入', 78, 92)
  ctx.restore()

  const tex = new CanvasTexture(c)
  tex.colorSpace = SRGBColorSpace
  return new MeshBasicMaterial({ map: tex })
}

/** 为单面薄标牌裁剪图集 UV 区间 [u0, u1] */
function remapAtlasUv(geo: BufferGeometry, tileIdx: 0 | 1 | 2): BufferGeometry {
  const uv = geo.getAttribute('uv')
  if (uv) {
    const u0 = tileIdx / 3
    const span = 1 / 3
    for (let i = 0; i < uv.count; i++) {
      uv.setX(i, u0 + uv.getX(i) * span)
    }
  }
  return geo
}

/** 精致圆角硬壳拉杆箱单位几何体（低面数高细节：仅 ~130 三角形/只） */
function buildSuitcaseGeometry(): BufferGeometry {
  return mergeBufferGeometries([
    roundedBoxGeometry(0.94, 0.88, 0.92, 0.11).translate(0, 0.05, 0),
    new BoxGeometry(0.98, 0.07, 0.96).translate(0, 0.23, 0),
    new BoxGeometry(0.98, 0.07, 0.96).translate(0, -0.11, 0),
    new BoxGeometry(0.28, 0.07, 0.14).translate(0, 0.51, 0),
    new BoxGeometry(0.1, 0.1, 0.12).translate(-0.34, -0.43, -0.34),
    new BoxGeometry(0.1, 0.1, 0.12).translate(0.34, -0.43, -0.34),
    new BoxGeometry(0.1, 0.1, 0.12).translate(-0.34, -0.43, 0.34),
    new BoxGeometry(0.1, 0.1, 0.12).translate(0.34, -0.43, 0.34),
  ])
}

/** 卫生间内外双侧自发光电子门控与反锁触控面板（彻底解决关门后舱内光线变暗及无标识看不清开关问题） */
function createWcControlPanelController(): {
  mat: MeshBasicMaterial
  update(open: boolean, locked: boolean): void
  dispose(): void
} {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    const fallback = new MeshBasicMaterial({ color: 0x22c55e })
    return {
      mat: fallback,
      update: (_open, locked) => {
        fallback.color.setHex(locked ? 0xef4444 : 0x22c55e)
      },
      dispose: () => fallback.dispose(),
    }
  }
  const c = document.createElement('canvas')
  c.width = 256
  c.height = 320
  const ctx = c.getContext?.('2d')
  if (!ctx) {
    const fallback = new MeshBasicMaterial({ color: 0x22c55e })
    return {
      mat: fallback,
      update: (_open, locked) => {
        fallback.color.setHex(locked ? 0xef4444 : 0x22c55e)
      },
      dispose: () => fallback.dispose(),
    }
  }

  const tex = new CanvasTexture(c)
  tex.colorSpace = SRGBColorSpace
  tex.magFilter = LinearFilter
  const mat = new MeshBasicMaterial({ map: tex })
  let lastKey = ''

  const draw = (open: boolean, locked: boolean): void => {
    const key = `${open ? 1 : 0}|${locked ? 1 : 0}`
    if (key === lastKey) return
    lastKey = key

    // 深色金属拉丝玻璃背板与银灰倒角外框
    ctx.fillStyle = '#0f172a'
    ctx.fillRect(0, 0, 256, 320)
    ctx.strokeStyle = '#94a3b8'
    ctx.lineWidth = 8
    ctx.strokeRect(6, 6, 244, 308)

    // 顶部状态指示灯栏
    const headerBg = locked ? '#991b1b' : '#065f46'
    const headerBorder = locked ? '#f87171' : '#34d399'
    const statusText = locked ? '🔒 已反锁 · 有人' : open ? '● 门已开 · 未锁' : '● 无人 · 未反锁'
    ctx.fillStyle = headerBg
    ctx.fillRect(20, 22, 216, 54)
    ctx.strokeStyle = headerBorder
    ctx.lineWidth = 3
    ctx.strokeRect(20, 22, 216, 54)
    ctx.fillStyle = '#ffffff'
    ctx.font = 'bold 23px system-ui, "PingFang SC", sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(statusText, 128, 50)

    // 中央大号自发光圆形触控主按键
    const cx = 128
    const cy = 172
    const r = 70
    ctx.fillStyle = locked ? '#451a03' : '#064e3b'
    ctx.beginPath()
    ctx.arc(cx, cy, r, 0, Math.PI * 2)
    ctx.fill()
    ctx.strokeStyle = locked ? '#fb923c' : '#2ee878'
    ctx.lineWidth = 8
    ctx.stroke()

    ctx.fillStyle = locked ? '#fed7aa' : '#ecfdf5'
    ctx.font = 'bold 28px system-ui, "PingFang SC", sans-serif'
    ctx.fillText(locked ? '解锁开门' : open ? '关门锁门' : '开门 / 锁门', cx, cy - 10)
    ctx.fillStyle = locked ? '#fdba74' : '#86efac'
    ctx.font = 'bold 16px system-ui, sans-serif'
    ctx.fillText(locked ? 'UNLOCK & OPEN' : 'DOOR / LOCK', cx, cy + 24)

    // 底部高对比操作提示
    ctx.fillStyle = '#e2e8f0'
    ctx.font = 'bold 17px system-ui, "PingFang SC", sans-serif'
    ctx.fillText(locked ? '点击自动解锁并开门' : '门内点锁门 · 门外点开关', 128, 280)

    tex.needsUpdate = true
  }

  draw(false, false)
  return {
    mat,
    update: draw,
    dispose: () => {
      tex.dispose()
      mat.dispose()
    },
  }
}

export class Interior {
  group = new Group()
  colliders: AABB[] = []
  curtains: CurtainRef[] = []
  lamps: LampRef[] = []
  luggageSlots: LuggageSlotRef[] = []
  boiler = new BoilerMachine()
  wcDoor = new WcDoorMachine()
  boilerPos = { x: -1.35, y: 1.04, z: -4.32 }
  readonly wcDoorCollider: AABB = makeAabb(-0.62, 1.0, -7.52, 0.08, 1.0, 0.42)

  private bagsMesh!: InstancedMesh
  private luggageSlotMesh!: InstancedMesh
  private curtainMesh!: InstancedMesh
  private lampDiscMesh!: InstancedMesh
  private lampConeMesh!: InstancedMesh
  private boilerBody!: Mesh
  private wcDoorMesh!: Mesh
  private wcLockMesh!: Mesh
  private wcPanelCtrl!: ReturnType<typeof createWcControlPanelController>
  private wcInteriorGroup = new Group()
  private lastWcPassable = false
  private onWcPassableChange?: (passable: boolean) => void

  private cup!: Mesh
  private water!: Mesh
  private ledMat!: MeshStandardMaterial
  private buttonMat!: MeshStandardMaterial
  private steam: Sprite[] = []
  private steamClock = new Clock(false)
  private lampScale = new Map<number, number>()
  private mTmp = new Matrix4()
  private posTmp = new Vector3()
  private quatTmp = new Quaternion()
  private scaleTmp = new Vector3()
  private lampOnColor = new Color(2.1, 1.72, 1.08)
  private lampOffColor = new Color(0.16, 0.17, 0.19)
  private dirtyCurtains = new Set<number>()
  private steamTex!: CanvasTexture
  private disposables: { dispose(): void }[] = []

  constructor(mats: MaterialLibrary, public shadows: boolean, sharedBuckets?: SharedStaticBuckets) {
    // 跨子区域共享几何桶：直接合并 cabin.ts 与 interior.ts 的同材质静态网格，直降 6 Draw Calls
    const rackGeos: BufferGeometry[] = []
    const glassGeos: BufferGeometry[] = sharedBuckets ? sharedBuckets.glass : []
    const darkGeos: BufferGeometry[] = sharedBuckets ? sharedBuckets.darkPanel : []
    const wallGeos: BufferGeometry[] = sharedBuckets ? sharedBuckets.wallUpper : []
    const metalGeos: BufferGeometry[] = sharedBuckets ? sharedBuckets.metal : []
    const woodGeos: BufferGeometry[] = sharedBuckets ? sharedBuckets.wood : []
    const porcelainGeos: BufferGeometry[] = []
    const redGeos: BufferGeometry[] = sharedBuckets ? sharedBuckets.safetyRed : []
    const signAtlasGeos: BufferGeometry[] = []

    const suitGeo = buildSuitcaseGeometry()
    const bagMat = new MeshStandardMaterial({ roughness: 0.42, metalness: 0.25 })
    this.disposables.push(bagMat)

    const luggageInstances: {
      x: number
      y: number
      z: number
      sx: number
      sy: number
      sz: number
      yaw: number
      hex: number
    }[] = []

    this.collectLuggageRacks(rackGeos, glassGeos, luggageInstances)
    this.buildCurtains(mats, rackGeos)
    this.buildLamps(darkGeos)
    this.collectServiceZone(
      mats,
      wallGeos,
      metalGeos,
      darkGeos,
      woodGeos,
      porcelainGeos,
      redGeos,
      signAtlasGeos,
      luggageInstances,
    )
    this.buildBoiler(mats, darkGeos, porcelainGeos, glassGeos, signAtlasGeos)
    this.collectCabinMicroProps(metalGeos, darkGeos, porcelainGeos)

    // 4 个可交互行李架空位（点击放上/取下随身拉杆箱；视觉衬垫并入 woodGeos，射线拾取盒设 material.visible=false 省 1 Draw Call）
    const slotDefs: { side: -1 | 1; z: number; label: string; hex: number }[] = [
      { side: 1, z: 5.4, label: '右行李架 3-4排空位', hex: 0xc98a4b },
      { side: -1, z: 3.8, label: '左行李架 5排空位', hex: 0x3b6e8c },
      { side: 1, z: 2.5, label: '右行李架 6-7排空位', hex: 0x8f3a3a },
      { side: -1, z: -1.1, label: '左行李架 10排空位', hex: 0x456b52 },
    ]
    const slotMarkerGeo = new BoxGeometry(0.32, 0.024, 0.48)
    const slotMarkerMat = new MeshBasicMaterial({ visible: false })
    this.disposables.push(slotMarkerMat)
    this.luggageSlotMesh = new InstancedMesh(slotMarkerGeo, slotMarkerMat, slotDefs.length)
    slotDefs.forEach((def, idx) => {
      woodGeos.push(boxSpecToGeo({ w: 0.3, h: 0.012, d: 0.46, x: def.side * 1.32, y: 1.896, z: def.z }))
      const bagInstanceId = luggageInstances.length
      luggageInstances.push({
        x: def.side * 1.32,
        y: 1.9 + 0.11,
        z: def.z,
        sx: 0.001,
        sy: 0.001,
        sz: 0.001,
        yaw: 0.05 * def.side,
        hex: def.hex,
      })
      this.luggageSlots.push({
        index: idx,
        bagInstanceId,
        side: def.side,
        z: def.z,
        label: def.label,
        hex: def.hex,
        machine: new LuggageSlotMachine(),
      })
      this.quatTmp.identity()
      this.mTmp.compose(this.posTmp.set(def.side * 1.32, 1.905, def.z), this.quatTmp, this.scaleTmp.set(1, 1, 1))
      this.luggageSlotMesh.setMatrixAt(idx, this.mTmp)
    })
    this.luggageSlotMesh.instanceMatrix.needsUpdate = true
    this.group.add(this.luggageSlotMesh)

    // 统一构建全车厢行李箱（静态 17 + 动态交互 4 = 1 个 InstancedMesh！）
    this.bagsMesh = new InstancedMesh(suitGeo, bagMat, luggageInstances.length)
    this.bagsMesh.instanceMatrix.setUsage(DynamicDrawUsage)
    const q = new Quaternion()
    const c = new Color()
    luggageInstances.forEach((b, i) => {
      q.setFromAxisAngle(AXIS_Y, b.yaw)
      this.mTmp.compose(this.posTmp.set(b.x, b.y, b.z), q, this.scaleTmp.set(b.sx, b.sy, b.sz))
      this.bagsMesh.setMatrixAt(i, this.mTmp)
      this.bagsMesh.setColorAt(i, c.setHex(b.hex))
    })
    this.bagsMesh.instanceMatrix.needsUpdate = true
    if (this.bagsMesh.instanceColor) this.bagsMesh.instanceColor.needsUpdate = true
    this.group.add(this.bagsMesh)

    // 统一按材质提交合并静态网格（行李架同属拉丝铝材直接并入 metalGeos，再省 1 Draw Call）
    for (const g of rackGeos) metalGeos.push(g)
    const walls = new Mesh(mergeBufferGeometries(wallGeos), mats.wallUpper)
    const metals = new Mesh(mergeBufferGeometries(metalGeos), mats.metal)
    const darks = new Mesh(mergeBufferGeometries(darkGeos), mats.darkPanel)
    const woods = new Mesh(mergeBufferGeometries(woodGeos), mats.wood)
    const porcelains = new Mesh(mergeBufferGeometries(porcelainGeos), mats.porcelain)
    const reds = new Mesh(mergeBufferGeometries(redGeos), mats.safetyRed)
    const glasses = new Mesh(mergeBufferGeometries(glassGeos), mats.glass)
    glasses.renderOrder = 2

    const signAtlasMat = buildServiceSignAtlas()
    this.disposables.push(signAtlasMat)
    const signs = new Mesh(mergeBufferGeometries(signAtlasGeos), signAtlasMat)

    for (const m of [walls, metals, darks, woods, porcelains]) m.receiveShadow = true
    this.group.add(walls, metals, darks, woods, porcelains, reds, glasses, signs)

    this.steamTex = steamTexture()
    this.disposables.push(this.steamTex)
    for (let i = 0; i < 3; i++) {
      const sm = new SpriteMaterial({
        map: this.steamTex,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: AdditiveBlending,
      })
      this.disposables.push(sm)
      const s = new Sprite(sm)
      s.scale.set(0.14, 0.14, 1)
      s.position.set(this.boilerPos.x + 0.28, this.boilerPos.y - 0.26, this.boilerPos.z)
      s.visible = false
      this.group.add(s)
      this.steam.push(s)
    }
  }

  /** 开放式铝合金行李架 + 电子座位号条 + 顶置行李箱槽位 */
  private collectLuggageRacks(
    rackGeos: BufferGeometry[],
    glassGeos: BufferGeometry[],
    luggageOut: { x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw: number; hex: number }[],
  ): void {
    const signSpecs: BoxSpec[] = []
    const zStart = 8.65
    const zEnd = -3.45
    const zMid = (zStart + zEnd) / 2
    const len = zStart - zEnd

    for (const side of [-1, 1] as const) {
      rackGeos.push(
        boxSpecToGeo({ w: 0.12, h: 0.042, d: len, x: side * 1.54, y: 1.88, z: zMid, aoBottom: 0.78 }),
        boxSpecToGeo({ w: 0.065, h: 0.075, d: len, x: side * 1.09, y: 1.895, z: zMid, r: 0.024, aoBottom: 0.82 }),
        boxSpecToGeo({ w: 0.025, h: 0.025, d: len, x: side * 1.13, y: 1.945, z: zMid, r: 0.01 }),
      )
      glassGeos.push(boxSpecToGeo({ w: 0.38, h: 0.016, d: len - 0.1, x: side * 1.31, y: 1.882, z: zMid }))

      for (const bz of [8.55, 6.64, 4.52, 2.4, 0.28, -1.84, -3.4]) {
        rackGeos.push(
          boxSpecToGeo({ w: 0.46, h: 0.036, d: 0.055, x: side * 1.32, y: 1.885, z: bz, r: 0.012 }),
          boxSpecToGeo({ w: 0.045, h: 0.24, d: 0.05, x: side * 1.57, y: 1.79, z: bz, rz: side * 0.28, r: 0.012 }),
        )
      }

      signSpecs.push({
        w: 0.018,
        h: 0.036,
        d: len - 0.2,
        x: side * 1.072,
        y: 1.868,
        z: zMid,
        ry: side === 1 ? Math.PI : 0,
      })
    }

    const signTex = seatStripTexture()
    const signMat = new MeshBasicMaterial({ map: signTex })
    this.disposables.push(signTex, signMat)
    this.group.add(new Mesh(mergeBufferGeometries(signSpecs.map(boxSpecToGeo)), signMat))

    const placements: { side: -1 | 1; z: number; sx: number; sy: number; sz: number; yaw: number; hex: number }[] = [
      { side: -1, z: 7.4, sx: 0.36, sy: 0.21, sz: 0.52, yaw: 0.06, hex: 0x2f4359 },
      { side: 1, z: 6.8, sx: 0.34, sy: 0.19, sz: 0.46, yaw: -0.08, hex: 0xb8bec7 },
      { side: -1, z: 4.9, sx: 0.38, sy: 0.23, sz: 0.56, yaw: -0.05, hex: 0x6e2c32 },
      { side: 1, z: 3.9, sx: 0.32, sy: 0.22, sz: 0.4, yaw: 0.14, hex: 0x3b4d3e },
      { side: -1, z: 2.8, sx: 0.35, sy: 0.2, sz: 0.48, yaw: 0.04, hex: 0x363a42 },
      { side: 1, z: 1.2, sx: 0.37, sy: 0.22, sz: 0.54, yaw: -0.05, hex: 0xc2a87e },
      { side: -1, z: 0.1, sx: 0.33, sy: 0.18, sz: 0.44, yaw: 0.11, hex: 0x4b5c73 },
      { side: 1, z: -1.4, sx: 0.36, sy: 0.21, sz: 0.5, yaw: -0.07, hex: 0x5c3e32 },
      { side: -1, z: -2.3, sx: 0.35, sy: 0.22, sz: 0.48, yaw: 0.03, hex: 0xa6adb5 },
      { side: 1, z: -2.8, sx: 0.32, sy: 0.19, sz: 0.42, yaw: 0.09, hex: 0x293240 },
    ]
    for (const p of placements) {
      luggageOut.push({
        x: p.side * 1.32,
        y: 1.9 + p.sy * 0.5,
        z: p.z,
        sx: p.sx,
        sy: p.sy,
        sz: p.sz,
        yaw: p.yaw,
        hex: p.hex,
      })
    }
  }

  /** 每窗一副下拉编织遮阳帘 */
  private buildCurtains(mats: MaterialLibrary, rackGeos: BufferGeometry[]): void {
    let idx = 0
    for (const side of [-1, 1] as const) {
      for (const bay of WINDOW_BAYS) {
        rackGeos.push(
          boxSpecToGeo({
            w: 0.055,
            h: 0.058,
            d: bay.halfW * 2 + 0.06,
            x: side * 1.61,
            y: 1.775,
            z: bay.z,
            r: 0.016,
          }),
        )
        this.curtains.push({ index: idx++, side, z: bay.z, machine: new CurtainMachine() })
        this.dirtyCurtains.add(idx - 1)
      }
    }
    const winSpan = (WINDOW_BAYS[0]?.halfW ?? 0.78) * 2 - 0.04
    const geo = new BoxGeometry(0.018, 0.96, winSpan)
    geo.translate(0.009, -0.48, 0)
    this.curtainMesh = new InstancedMesh(geo, mats.curtain, this.curtains.length)
    this.curtainMesh.instanceMatrix.setUsage(DynamicDrawUsage)
    this.group.add(this.curtainMesh)
  }

  /** 阅读射灯（无灯点亮时自动隐藏光锥 Mesh 省 Draw Call） */
  private buildLamps(darkGeos: BufferGeometry[]): void {
    let idx = 0
    for (const side of [-1, 1] as const) {
      for (const bay of WINDOW_BAYS) {
        darkGeos.push(
          boxSpecToGeo({
            w: 0.28,
            h: 0.036,
            d: 0.11,
            x: side * 1.33,
            y: 1.856,
            z: bay.z,
            r: 0.01,
          }),
        )
        this.lamps.push({ index: idx++, side, z: bay.z, on: false })
        this.lampScale.set(idx - 1, 0)
      }
    }

    const discGeo = new CylinderGeometry(0.045, 0.045, 0.016, 10)
    const discMat = new MeshBasicMaterial({ color: 0xffffff })
    this.disposables.push(discMat)
    this.lampDiscMesh = new InstancedMesh(discGeo, discMat, this.lamps.length)

    const coneGeo = new ConeGeometry(0.2, 0.68, 10, 1, true)
    coneGeo.translate(0, -0.34, 0)
    const coneMat = new MeshBasicMaterial({
      color: 0xffdc96,
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
      blending: AdditiveBlending,
    })
    this.disposables.push(coneMat)
    this.lampConeMesh = new InstancedMesh(coneGeo, coneMat, this.lamps.length)
    this.lampConeMesh.visible = false
    for (const m of [this.lampDiscMesh, this.lampConeMesh]) {
      m.instanceMatrix.setUsage(DynamicDrawUsage)
      this.group.add(m)
    }
    this.refreshLampMatrices()
  }

  private refreshLampMatrices(): void {
    let anyConeVisible = false
    for (const lamp of this.lamps) {
      const s = this.lampScale.get(lamp.index) ?? 0
      if (s > 0.01) anyConeVisible = true
      this.quatTmp.identity()
      this.mTmp.compose(
        this.posTmp.set(lamp.side * 1.33, 1.836, lamp.z),
        this.quatTmp,
        this.scaleTmp.set(1, 1, 1),
      )
      this.lampDiscMesh.setMatrixAt(lamp.index, this.mTmp)
      this.lampDiscMesh.setColorAt(lamp.index, lamp.on ? this.lampOnColor : this.lampOffColor)

      this.quatTmp.setFromAxisAngle(new Vector3(0, 0, 1), lamp.side * 20 * DEG)
      this.mTmp.compose(
        this.posTmp.set(lamp.side * 1.33, 1.83, lamp.z),
        this.quatTmp,
        this.scaleTmp.set(s, s, s),
      )
      this.lampConeMesh.setMatrixAt(lamp.index, this.mTmp)
    }
    this.lampConeMesh.visible = anyConeVisible
    this.lampDiscMesh.instanceMatrix.needsUpdate = true
    if (this.lampDiscMesh.instanceColor) this.lampDiscMesh.instanceColor.needsUpdate = true
    if (anyConeVisible) this.lampConeMesh.instanceMatrix.needsUpdate = true
  }

  toggleLamp(index: number): void {
    const lamp = this.lamps[index]
    if (!lamp) return
    lamp.on = !lamp.on
    this.refreshLampMatrices()
  }

  private collectServiceZone(
    mats: MaterialLibrary,
    wallGeos: BufferGeometry[],
    metalGeos: BufferGeometry[],
    darkGeos: BufferGeometry[],
    woodGeos: BufferGeometry[],
    porcelainGeos: BufferGeometry[],
    redGeos: BufferGeometry[],
    signAtlasGeos: BufferGeometry[],
    luggageOut: { x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw: number; hex: number }[],
  ): void {
    // ---- A. 右前：三层大件行李存放柜 ----
    const lugZ0 = -3.72
    const lugZ1 = -5.68
    const lugZMid = (lugZ0 + lugZ1) / 2
    const lugLen = lugZ0 - lugZ1
    wallGeos.push(
      boxSpecToGeo({ w: 0.9, h: 2.26, d: 0.08, x: 1.19, y: 1.13, z: lugZ0, aoBottom: 0.72, aoTop: 0.9 }),
      boxSpecToGeo({ w: 0.9, h: 2.26, d: 0.08, x: 1.19, y: 1.13, z: lugZ1, aoBottom: 0.72, aoTop: 0.9 }),
    )
    woodGeos.push(
      boxSpecToGeo({ w: 0.03, h: 2.24, d: 0.09, x: 0.74, y: 1.12, z: lugZ0, r: 0.01 }),
      boxSpecToGeo({ w: 0.03, h: 2.24, d: 0.09, x: 0.74, y: 1.12, z: lugZ1, r: 0.01 }),
    )
    darkGeos.push(boxSpecToGeo({ w: 0.86, h: 0.04, d: lugLen - 0.08, x: 1.2, y: 0.02, z: lugZMid }))
    for (const sy of [0.84, 1.54]) {
      metalGeos.push(
        boxSpecToGeo({ w: 0.86, h: 0.045, d: lugLen - 0.08, x: 1.2, y: sy, z: lugZMid, r: 0.014 }),
        boxSpecToGeo({ w: 0.036, h: 0.036, d: lugLen - 0.08, x: 0.79, y: sy + 0.14, z: lugZMid, r: 0.014 }),
      )
    }
    metalGeos.push(boxSpecToGeo({ w: 0.036, h: 0.036, d: lugLen - 0.08, x: 0.79, y: 0.22, z: lugZMid, r: 0.014 }))

    const bigCases: { x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw: number; hex: number }[] = [
      { x: 1.24, y: 0.04, z: -4.08, sx: 0.46, sy: 0.68, sz: 0.28, yaw: 0.08, hex: 0x2a3e54 },
      { x: 1.26, y: 0.04, z: -4.52, sx: 0.44, sy: 0.64, sz: 0.27, yaw: -0.05, hex: 0x732d32 },
      { x: 1.22, y: 0.04, z: -4.98, sx: 0.48, sy: 0.72, sz: 0.3, yaw: 0.04, hex: 0xb6bdc6 },
      { x: 1.28, y: 0.04, z: -5.4, sx: 0.4, sy: 0.58, sz: 0.25, yaw: -0.1, hex: 0x2f333b },
      { x: 1.24, y: 0.865, z: -4.18, sx: 0.42, sy: 0.56, sz: 0.25, yaw: -0.06, hex: 0x3b5241 },
      { x: 1.25, y: 0.865, z: -4.74, sx: 0.38, sy: 0.5, sz: 0.24, yaw: 0.12, hex: 0xc4a777 },
      { x: 1.23, y: 0.865, z: -5.28, sx: 0.44, sy: 0.58, sz: 0.26, yaw: -0.04, hex: 0x485870 },
    ]
    for (const b of bigCases) {
      luggageOut.push({ ...b, y: b.y + b.sy * 0.5 })
    }
    this.colliders.push(makeAabb(1.18, 1.0, lugZMid, 0.47, 1.0, lugLen / 2 + 0.06))

    // ---- B. 左前：茶水柜隔墙 & 双口分类垃圾柜 ----
    wallGeos.push(
      boxSpecToGeo({ w: 0.62, h: 2.26, d: 0.08, x: -1.34, y: 1.13, z: -3.72, aoBottom: 0.72, aoTop: 0.9 }),
      boxSpecToGeo({ w: 0.62, h: 2.26, d: 0.08, x: -1.34, y: 1.13, z: -5.68, aoBottom: 0.72, aoTop: 0.9 }),
      boxSpecToGeo({ w: 0.56, h: 0.64, d: 1.88, x: -1.36, y: 1.94, z: -4.7, aoBottom: 0.85, aoTop: 0.92 }),
    )
    metalGeos.push(
      boxSpecToGeo({ w: 0.54, h: 0.96, d: 0.8, x: -1.36, y: 0.48, z: -5.23, r: 0.018, aoBottom: 0.72 }),
    )
    darkGeos.push(
      boxSpecToGeo({ w: 0.03, h: 0.16, d: 0.28, x: -1.085, y: 0.74, z: -5.04, r: 0.01 }),
      boxSpecToGeo({ w: 0.03, h: 0.16, d: 0.28, x: -1.085, y: 0.74, z: -5.41, r: 0.01 }),
    )
    signAtlasGeos.push(
      remapAtlasUv(new PlaneGeometry(0.56, 0.22), 1).rotateY(Math.PI / 2).translate(-1.082, 0.44, -5.23),
    )
    this.colliders.push(makeAabb(-1.34, 1.0, -4.7, 0.31, 1.0, 1.02))

    // ---- C. 右后：开放式盥洗台 ----
    const vanZ0 = -6.02
    const vanZ1 = -8.95
    const vanZMid = (vanZ0 + vanZ1) / 2
    wallGeos.push(
      boxSpecToGeo({ w: 0.9, h: 2.26, d: 0.09, x: 1.19, y: 1.13, z: vanZ0, aoBottom: 0.72, aoTop: 0.9 }),
      boxSpecToGeo({ w: 0.9, h: 2.26, d: 0.09, x: 1.19, y: 1.13, z: vanZ1, aoBottom: 0.72, aoTop: 0.9 }),
      boxSpecToGeo({ w: 0.08, h: 2.26, d: 2.86, x: 1.6, y: 1.13, z: vanZMid, aoBottom: 0.78, aoTop: 0.92 }),
    )
    woodGeos.push(
      boxSpecToGeo({ w: 0.035, h: 2.24, d: 0.1, x: 0.74, y: 1.12, z: vanZ0, r: 0.01 }),
      boxSpecToGeo({ w: 0.035, h: 2.24, d: 0.1, x: 0.74, y: 1.12, z: vanZ1, r: 0.01 }),
      boxSpecToGeo({ w: 0.52, h: 0.74, d: 2.76, x: 1.34, y: 0.39, z: vanZMid, r: 0.015, aoBottom: 0.68 }),
    )
    porcelainGeos.push(
      boxSpecToGeo({ w: 0.58, h: 0.075, d: 2.8, x: 1.31, y: 0.81, z: vanZMid, r: 0.02 }),
      boxSpecToGeo({ w: 0.09, h: 0.09, d: 2.8, x: 1.56, y: 0.88, z: vanZMid, r: 0.015 }),
      boxSpecToGeo({ w: 0.12, h: 0.22, d: 0.28, x: 1.51, y: 1.32, z: -6.48, r: 0.018 }),
    )
    darkGeos.push(boxSpecToGeo({ w: 0.34, h: 0.02, d: 0.54, x: 1.28, y: 0.842, z: vanZMid, r: 0.01 }))
    metalGeos.push(
      boxSpecToGeo({ w: 0.16, h: 0.032, d: 0.036, x: 1.44, y: 0.96, z: vanZMid, r: 0.012 }),
      boxSpecToGeo({ w: 0.038, h: 0.14, d: 0.038, x: 1.5, y: 0.9, z: vanZMid, r: 0.012 }),
      boxSpecToGeo({ w: 0.07, h: 0.15, d: 0.07, x: 1.47, y: 0.91, z: vanZMid - 0.38, r: 0.02 }),
      boxSpecToGeo({ w: 0.03, h: 0.03, d: 0.62, x: 1.0, y: 0.78, z: vanZMid + 0.82, r: 0.012 }),
    )

    const mirrorMesh = new Mesh(roundedBoxGeometry(0.025, 0.88, 1.56, 0.02), mats.mirror)
    mirrorMesh.position.set(1.545, 1.44, vanZMid)
    this.group.add(mirrorMesh)
    const haloMesh = new Mesh(new BoxGeometry(0.015, 0.93, 1.62), mats.stripOn)
    haloMesh.position.set(1.558, 1.44, vanZMid)
    this.group.add(haloMesh)
    this.colliders.push(makeAabb(1.24, 1.0, vanZMid, 0.42, 1.0, 1.5))

    // ---- D. 左后：可进入式卫生间包间（门关闭时内部细部网格自动 visible=false 裁剪 = 0 开销）----
    const wcZ0 = -5.96
    const wcZ1 = -8.95
    const wcZMid = (wcZ0 + wcZ1) / 2
    const doorZMin = -7.94
    const doorZMax = -7.1
    wallGeos.push(
      // 过道侧隔墙分三段：门前实墙 + 门后实墙 + 门楣上方墙体（留出 0.84m × 1.98m 门洞）
      boxSpecToGeo({ w: 0.09, h: 2.28, d: wcZ0 - doorZMax, x: -0.62, y: 1.14, z: (wcZ0 + doorZMax) / 2, aoBottom: 0.72, aoTop: 0.9 }),
      boxSpecToGeo({ w: 0.09, h: 2.28, d: doorZMin - wcZ1, x: -0.62, y: 1.14, z: (doorZMin + wcZ1) / 2, aoBottom: 0.72, aoTop: 0.9 }),
      boxSpecToGeo({ w: 0.09, h: 0.3, d: doorZMax - doorZMin, x: -0.62, y: 2.13, z: -7.52 }),
      // 前后封墙
      boxSpecToGeo({ w: 1.02, h: 2.28, d: 0.09, x: -1.13, y: 1.14, z: wcZ0, aoBottom: 0.72, aoTop: 0.9 }),
      boxSpecToGeo({ w: 1.02, h: 2.28, d: 0.09, x: -1.13, y: 1.14, z: wcZ1, aoBottom: 0.72, aoTop: 0.9 }),
    )
    // 可点击推拉门扇（居中嵌于 -0.62 门槽，内外双侧均配立体拉手，从卫生间内部也能清晰识别门扇边缘）
    const wcDoorGeo = mergeBufferGeometries([
      boxSpecToGeo({ w: 0.036, h: 1.96, d: 0.84, x: 0, y: 0.99, z: 0, r: 0.012, aoBottom: 0.76 }),
      boxSpecToGeo({ w: 0.024, h: 0.16, d: 0.04, x: 0.026, y: 1.04, z: 0.28, r: 0.006 }), // 外侧拉手
      boxSpecToGeo({ w: 0.024, h: 0.16, d: 0.04, x: -0.026, y: 1.04, z: 0.28, r: 0.006 }), // 内侧拉手
    ])
    this.wcDoorMesh = new Mesh(wcDoorGeo, mats.wood)
    this.wcDoorMesh.position.set(-0.62, 0, -7.52)
    this.group.add(this.wcDoorMesh)

    darkGeos.push(
      boxSpecToGeo({ w: 0.44, h: 0.68, d: 0.04, x: -1.14, y: 0.72, z: wcZ0 + 0.04, r: 0.01 }),
      // 卫生间电子门控/反锁开关深色底座壳（门内左右双门框各一块 + 门外过道侧一块，0 新增 Draw Call）
      boxSpecToGeo({ w: 0.028, h: 0.25, d: 0.2, x: -0.678, y: 1.24, z: -6.95, r: 0.008 }),
      boxSpecToGeo({ w: 0.028, h: 0.25, d: 0.2, x: -0.678, y: 1.24, z: -8.09, r: 0.008 }),
      boxSpecToGeo({ w: 0.024, h: 0.22, d: 0.17, x: -0.565, y: 1.24, z: -6.95, r: 0.008 }),
    )
    signAtlasGeos.push(
      remapAtlasUv(new PlaneGeometry(0.3, 0.15), 2).rotateY(Math.PI / 2).translate(-0.566, 1.62, -6.58),
    )

    // 独立常驻的自发光电子门控与反锁触控面板（直接挂在 this.group 上，永不随内部裁剪而消失！）
    // 门内前后两侧门框（z = -6.95 与 z = -8.09）同步显示，竖屏在包间内朝任意一侧转身均一眼可见
    this.wcPanelCtrl = createWcControlPanelController()
    this.disposables.push(this.wcPanelCtrl)
    const wcPanelGeo = mergeBufferGeometries([
      new PlaneGeometry(0.18, 0.23).rotateY(-Math.PI / 2).translate(-0.694, 1.24, -6.95), // 门内前侧主控屏
      new PlaneGeometry(0.18, 0.23).rotateY(-Math.PI / 2).translate(-0.694, 1.24, -8.09), // 门内后侧联动屏
      new PlaneGeometry(0.15, 0.2).rotateY(Math.PI / 2).translate(-0.551, 1.24, -6.95), // 门外过道触控屏
    ])
    this.wcLockMesh = new Mesh(wcPanelGeo, this.wcPanelCtrl.mat)
    this.group.add(this.wcLockMesh)

    // 卫生间内部细部网格（顶置柔光照明灯盘 + 坐便器 + 小洗手盆 + 镜面 + 红色紧急呼叫按钮）
    const wcCeilingLamp = new Mesh(new BoxGeometry(0.36, 0.026, 0.88), mats.stripOn)
    wcCeilingLamp.position.set(-1.14, 2.25, -7.45)
    const wcPorcelain = mergeBufferGeometries([
      // 坐便器底座 + 座圈 + 水箱
      cylSpecToGeo({ rt: 0.19, rb: 0.15, h: 0.42, x: -1.24, y: 0.21, z: -8.38, segs: 12 }),
      roundedBoxGeometry(0.42, 0.06, 0.46, 0.025).translate(-1.24, 0.44, -8.36),
      roundedBoxGeometry(0.42, 0.48, 0.18, 0.025).translate(-1.24, 0.66, -8.72),
      // 角落小洗手盆台面
      roundedBoxGeometry(0.36, 0.08, 0.48, 0.02).translate(-1.38, 0.82, -6.52),
    ])
    const wcMetal = mergeBufferGeometries([
      // 水龙头 + 不锈钢扶手 + 冲水按钮
      boxSpecToGeo({ w: 0.12, h: 0.03, d: 0.03, x: -1.48, y: 0.92, z: -6.52, r: 0.008 }),
      boxSpecToGeo({ w: 0.03, h: 0.03, d: 0.62, x: -1.56, y: 0.78, z: -8.15, r: 0.008 }),
    ])
    const wcMirror = new Mesh(roundedBoxGeometry(0.02, 0.64, 0.44, 0.015), mats.mirror)
    wcMirror.position.set(-1.58, 1.38, -6.52)
    const wcSos = new Mesh(roundedBoxGeometry(0.03, 0.11, 0.09, 0.01), mats.safetyRed)
    wcSos.position.set(-1.58, 1.05, -7.85)
    this.wcInteriorGroup.add(
      wcCeilingLamp,
      new Mesh(wcPorcelain, mats.porcelain),
      new Mesh(wcMetal, mats.metal),
      wcMirror,
      wcSos,
    )
    this.wcInteriorGroup.visible = false
    this.group.add(this.wcInteriorGroup)

    for (const ex of [-1.24, -1.04]) {
      redGeos.push(
        cylSpecToGeo({ rt: 0.062, rb: 0.062, h: 0.46, x: ex, y: 0.65, z: wcZ0 + 0.06, segs: 10, aoBottom: 0.72 }),
        cylSpecToGeo({ rt: 0.032, rb: 0.062, h: 0.06, x: ex, y: 0.91, z: wcZ0 + 0.06, segs: 10 }),
      )
      metalGeos.push(boxSpecToGeo({ w: 0.07, h: 0.035, d: 0.04, x: ex, y: 0.955, z: wcZ0 + 0.06, r: 0.008 }))
    }
    // 卫生间三面实墙碰撞（门洞处由动态 wcDoorCollider 控制）
    this.colliders.push(
      makeAabb(-0.62, 1.0, (wcZ0 + doorZMax) / 2, 0.06, 1.0, (wcZ0 - doorZMax) / 2),
      makeAabb(-0.62, 1.0, (doorZMin + wcZ1) / 2, 0.06, 1.0, (doorZMin - wcZ1) / 2),
      makeAabb(-1.13, 1.0, wcZ0, 0.52, 1.0, 0.06),
      makeAabb(-1.13, 1.0, wcZ1, 0.52, 1.0, 0.06),
    )

    const shPlane1 = new PlaneGeometry(1.05, 2.2).rotateX(-Math.PI / 2).translate(1.16, 0.003, lugZMid)
    const shPlane2 = new PlaneGeometry(0.76, 2.2).rotateX(-Math.PI / 2).translate(-1.3, 0.003, -4.7)
    const shPlane3 = new PlaneGeometry(1.02, 3.1).rotateX(-Math.PI / 2).translate(1.18, 0.003, vanZMid)
    const shPlane4 = new PlaneGeometry(1.18, 3.2).rotateX(-Math.PI / 2).translate(-1.1, 0.003, wcZMid)
    this.group.add(new Mesh(mergeBufferGeometries([shPlane1, shPlane2, shPlane3, shPlane4]), mats.contactShadow))

    // ---- E. 窗间柱衣帽钩 + 红色安全锤 ----
    const pillarZs = [6.64, 4.52, 2.4, 0.28, -1.84]
    for (const side of [-1, 1] as const) {
      pillarZs.forEach((pz, pi) => {
        metalGeos.push(
          boxSpecToGeo({ w: 0.022, h: 0.075, d: 0.032, x: side * 1.615, y: 1.56, z: pz, r: 0.006 }),
          boxSpecToGeo({ w: 0.042, h: 0.018, d: 0.018, x: side * 1.595, y: 1.575, z: pz, r: 0.005 }),
        )
        if (pi % 2 === 0) {
          darkGeos.push(boxSpecToGeo({ w: 0.026, h: 0.2, d: 0.09, x: side * 1.615, y: 1.32, z: pz + 0.14, r: 0.008 }))
          redGeos.push(
            boxSpecToGeo({ w: 0.024, h: 0.15, d: 0.026, x: side * 1.595, y: 1.31, z: pz + 0.14, r: 0.008 }),
            boxSpecToGeo({ w: 0.026, h: 0.028, d: 0.095, x: side * 1.592, y: 1.38, z: pz + 0.14, r: 0.006 }),
          )
        }
      })
    }
  }

  /** 嵌入式不锈钢电茶炉（静态附件全部并入共享材质桶，待机时水杯与水位隐藏不耗 Draw Call） */
  private buildBoiler(
    mats: MaterialLibrary,
    darkGeos: BufferGeometry[],
    porcelainGeos: BufferGeometry[],
    glassGeos: BufferGeometry[],
    signAtlasGeos: BufferGeometry[],
  ): void {
    const { x, y, z } = this.boilerPos
    const body = new Mesh(roundedBoxGeometry(0.52, 1.24, 0.96, 0.022), mats.metal)
    body.position.set(x, y - 0.06, z)
    body.castShadow = this.shadows
    this.boilerBody = body
    this.group.add(body)

    // 接水壁龛内腔 + 出水嘴 + 沥水盘并入 darkGeos
    darkGeos.push(
      new BoxGeometry(0.14, 0.44, 0.48).translate(x + 0.21, y - 0.16, z),
      new CylinderGeometry(0.018, 0.018, 0.11, 8).translate(x + 0.25, y - 0.04, z),
      new BoxGeometry(0.18, 0.028, 0.46).translate(x + 0.24, y - 0.36, z),
    )

    // 98℃ 数码温控与高温防烫标识并入三合一标牌图集
    signAtlasGeos.push(
      remapAtlasUv(new PlaneGeometry(0.48, 0.24), 0).rotateY(Math.PI / 2).translate(x + 0.264, y + 0.24, z),
    )

    // 侧挂透明一次性纸杯筒并入 glassGeos，内部白纸杯柱并入 porcelainGeos
    porcelainGeos.push(new CylinderGeometry(0.036, 0.034, 0.34, 10).translate(x + 0.27, y + 0.06, z - 0.36))
    glassGeos.push(new CylinderGeometry(0.044, 0.044, 0.42, 10).translate(x + 0.27, y + 0.06, z - 0.36))

    this.buttonMat = new MeshStandardMaterial({
      color: 0xd93829,
      emissive: 0x8a1a12,
      emissiveIntensity: 0.75,
      roughness: 0.35,
    })
    this.disposables.push(this.buttonMat)
    const button = new Mesh(new CylinderGeometry(0.036, 0.036, 0.028, 12), this.buttonMat)
    button.rotation.z = Math.PI / 2
    button.position.set(x + 0.268, y + 0.24, z + 0.32)
    this.group.add(button)

    this.ledMat = new MeshStandardMaterial({
      color: 0x30ff60,
      emissive: 0x30ff60,
      emissiveIntensity: 1.25,
      roughness: 0.35,
    })
    this.disposables.push(this.ledMat)
    const led = new Mesh(new BoxGeometry(0.018, 0.034, 0.24), this.ledMat)
    led.position.set(x + 0.266, y + 0.4, z)
    this.group.add(led)

    const cupMat = new MeshStandardMaterial({ color: 0xf4f1e8, roughness: 0.55 })
    const waterMat = new MeshStandardMaterial({
      color: 0x6ec3d0,
      transparent: true,
      opacity: 0.78,
      roughness: 0.12,
    })
    this.disposables.push(cupMat, waterMat)
    this.cup = new Mesh(new CylinderGeometry(0.036, 0.028, 0.095, 10), cupMat)
    this.cup.position.set(x + 0.25, y - 0.3, z)
    this.cup.scale.setScalar(0.001)
    this.cup.visible = false
    this.group.add(this.cup)

    this.water = new Mesh(new CylinderGeometry(0.032, 0.026, 0.084, 10), waterMat)
    this.water.position.set(x + 0.25, y - 0.3, z)
    this.water.scale.set(1, 0.001, 1)
    this.water.visible = false
    this.group.add(this.water)
  }

  /** 窗台及预展开小桌板旅客随身生活微道具（全部并入共享材质桶 = 0 新增 Draw Call） */
  private collectCabinMicroProps(
    metalGeos: BufferGeometry[],
    darkGeos: BufferGeometry[],
    porcelainGeos: BufferGeometry[],
  ): void {
    metalGeos.push(
      cylSpecToGeo({ rt: 0.032, rb: 0.03, h: 0.17, x: -1.61, y: 0.87, z: 6.1, segs: 10 }),
      cylSpecToGeo({ rt: 0.033, rb: 0.033, h: 0.15, x: 1.61, y: 0.86, z: -0.5, segs: 10 }),
      // 第 4 排 A 座预展开小桌板上的轻薄银色笔记本电脑底座（Row 3 col 0: z = 8.15 - 3*0.96 = 5.27, 桌板面 z ≈ 4.85, y ≈ 0.90）
      boxSpecToGeo({ w: 0.24, h: 0.011, d: 0.17, x: -1.44, y: 0.908, z: 4.85, ry: 0.06, r: 0.004 }),
    )
    darkGeos.push(
      cylSpecToGeo({ rt: 0.031, rb: 0.032, h: 0.028, x: -1.61, y: 0.965, z: 6.1, segs: 10 }),
      boxSpecToGeo({ w: 0.074, h: 0.009, d: 0.15, x: -1.605, y: 0.791, z: 2.15, ry: 0.18, r: 0.004 }),
      boxSpecToGeo({ w: 0.074, h: 0.009, d: 0.15, x: 1.605, y: 0.791, z: 3.75, ry: -0.14, r: 0.004 }),
      // 轻薄笔记本电脑掀开屏幕（微倾 108°）
      boxSpecToGeo({ w: 0.24, h: 0.16, d: 0.008, x: -1.44, y: 0.985, z: 4.93, rx: -0.26, ry: 0.06, r: 0.004 }),
    )
    porcelainGeos.push(
      cylSpecToGeo({ rt: 0.034, rb: 0.028, h: 0.12, x: 1.61, y: 0.845, z: 4.05, segs: 10 }),
      boxSpecToGeo({ w: 0.08, h: 0.022, d: 0.21, x: -1.605, y: 0.797, z: -2.4, ry: 0.06, r: 0.005 }),
      // 第 8 排 F 座预展开小桌板上的咖啡杯 + 高铁车票卡片（Row 7 col 4: z = 8.15 - 7*0.96 = 1.43, 桌板面 z ≈ 1.01, y ≈ 0.90）
      cylSpecToGeo({ rt: 0.036, rb: 0.028, h: 0.095, x: 1.45, y: 0.948, z: 1.04, segs: 10 }),
      boxSpecToGeo({ w: 0.085, h: 0.004, d: 0.054, x: 1.31, y: 0.906, z: 0.99, ry: -0.18 }),
    )
  }

  toggleCurtain(index: number): void {
    this.curtains[index]?.machine.toggle()
  }

  curtainOpenRatio(): number {
    if (this.curtains.length === 0) return 1
    let sum = 0
    for (const c of this.curtains) sum += 1 - c.machine.amount
    return sum / this.curtains.length
  }

  boilerPress(): string {
    const prev = this.boiler.state
    const ok = this.boiler.press()
    if (!ok) return '正在出水（98℃），请稍候'
    if (prev === 'idle') {
      this.steamClock.start()
      return '正在接开水，小心高温烫伤'
    }
    return '已取走热茶杯'
  }

  toggleLuggageSlot(index: number): string {
    const slot = this.luggageSlots[index]
    if (!slot) return ''
    if (!slot.machine.toggle()) return '行李正在移动中，请稍候'
    return slot.machine.state === 'stowing' ? `正在将行李箱托举放上：${slot.label}` : `正在取下行李箱：${slot.label}`
  }

  toggleWcDoor(): string {
    const opened = this.wcDoor.toggleDoor()
    return opened ? '卫生间门已推开，可步入使用' : '卫生间门已关闭（点击门旁电子开关可反锁或开门）'
  }

  toggleWcLock(): string {
    const locked = this.wcDoor.toggleLock()
    return locked
      ? '卫生间门已关闭并反锁 · 再次点击门旁发光开关即可解锁开门'
      : '卫生间已解锁并自动开门，可直接走出'
  }

  /** 判断玩家是否已步入卫生间包间内部（x < -0.62 且处于包间纵深范围内）。 */
  isPlayerInsideWc(px: number, pz: number): boolean {
    return px < -0.62 && pz >= -9.05 && pz <= -5.9
  }

  /** 判断玩家是否处于卫生间内部或紧邻门口（用于防止人在里面关门未反锁时内部设施被裁剪）。 */
  isPlayerNearWc(px: number, pz: number): boolean {
    return px < -0.35 && pz >= -9.25 && pz <= -5.7
  }

  setOnWcPassableChange(cb: (passable: boolean) => void): void {
    this.onWcPassableChange = cb
  }

  get isWcOccupied(): boolean {
    return this.wcDoor.locked
  }

  update(dt: number, playerX = 0, playerZ = 0): boolean {
    let animating = false
    for (const c of this.curtains) {
      const before = c.machine.amount
      c.machine.update(dt)
      if (c.machine.state === 'lowering' || c.machine.state === 'rising') {
        animating = true
        this.dirtyCurtains.add(c.index)
      } else if (c.machine.amount !== before) {
        this.dirtyCurtains.add(c.index)
      }
    }
    if (this.dirtyCurtains.size > 0) {
      for (const idx of this.dirtyCurtains) {
        const c = this.curtains[idx]
        if (!c) continue
        const amt = Math.max(0.03, c.machine.amount)
        this.quatTmp.identity()
        this.mTmp.compose(
          this.posTmp.set(c.side * 1.61, 1.75, c.z),
          this.quatTmp,
          this.scaleTmp.set(1, amt, 1),
        )
        this.curtainMesh.setMatrixAt(idx, this.mTmp)
      }
      this.dirtyCurtains.clear()
      this.curtainMesh.instanceMatrix.needsUpdate = true
    }

    // ---- 行李架放/取行李箱弧线动画 ----
    let bagsDirty = false
    for (const slot of this.luggageSlots) {
      if (slot.machine.update(dt)) {
        animating = true
        bagsDirty = true
        const p = slot.machine.progress
        const ease = p * p * (3 - 2 * p)
        // 从过道低位 (x=side*0.55, y=1.18) 弧线托举至行李架槽位 (x=side*1.32, y=2.01)
        const bx = slot.side * (0.55 + ease * 0.77)
        const by = 1.18 + ease * 0.83 + Math.sin(ease * Math.PI) * 0.14
        const s = Math.max(0.001, Math.min(1, p * 2.2))
        this.quatTmp.setFromAxisAngle(AXIS_Y, 0.05 * slot.side)
        this.mTmp.compose(
          this.posTmp.set(bx, by, slot.z),
          this.quatTmp,
          this.scaleTmp.set(0.35 * s, 0.21 * s, 0.48 * s),
        )
        this.bagsMesh.setMatrixAt(slot.bagInstanceId, this.mTmp)
      }
    }
    if (bagsDirty) {
      this.bagsMesh.instanceMatrix.needsUpdate = true
    }

    // ---- 卫生间推拉门、内外自发光触控开关与在场防裁剪保护 ----
    if (this.wcDoor.update(dt)) {
      animating = true
      const e = 1 - (1 - this.wcDoor.openness) * (1 - this.wcDoor.openness)
      this.wcDoorMesh.position.z = -7.52 - e * 0.78
    }
    this.wcInteriorGroup.visible = this.wcDoor.shouldRenderInterior(this.isPlayerNearWc(playerX, playerZ))
    this.wcPanelCtrl.update(this.wcDoor.open, this.wcDoor.locked)
    const wcPassable = this.wcDoor.isPassable
    if (wcPassable !== this.lastWcPassable) {
      this.lastWcPassable = wcPassable
      this.onWcPassableChange?.(wcPassable)
    }

    const boilerBefore = this.boiler.state
    this.boiler.update(dt)
    if (this.boiler.state !== boilerBefore) animating = true
    const dispensing = this.boiler.state === 'dispensing'
    if (dispensing) animating = true
    const cupTarget = this.boiler.state === 'idle' ? 0.001 : 1
    this.cup.scale.x += (cupTarget - this.cup.scale.x) * Math.min(1, dt * 8)
    this.cup.scale.y = this.cup.scale.x
    this.cup.scale.z = this.cup.scale.x
    const cupActive = this.cup.scale.x > 0.02
    this.cup.visible = cupActive
    const wp = Math.max(0.001, this.boiler.progress)
    this.water.visible = cupActive && wp > 0.015
    if (this.water.visible) {
      this.water.scale.set(this.cup.scale.x, wp, this.cup.scale.x)
      this.water.position.y = this.boilerPos.y - 0.3 - 0.045 + (0.084 * wp) / 2
    }

    if (dispensing) {
      const blink = 0.6 + 0.4 * Math.sin(performance.now() * 0.012)
      this.ledMat.color.setRGB(1 * blink, 0.55 * blink, 0.1 * blink)
      this.ledMat.emissive.copy(this.ledMat.color)
    } else {
      this.ledMat.color.setRGB(0.19, 1, 0.38)
      this.ledMat.emissive.copy(this.ledMat.color)
    }

    const steamOn = this.boiler.isSteamVisible
    const t = this.steamClock.getElapsedTime()
    for (let i = 0; i < this.steam.length; i++) {
      const sp = this.steam[i]
      if (!sp) continue
      if (!steamOn) {
        sp.visible = false
        continue
      }
      sp.visible = true
      const life = (t * 0.8 + i * 0.33) % 1
      sp.position.set(
        this.boilerPos.x + 0.25 + Math.sin(life * 6.28 + i) * 0.025,
        this.boilerPos.y - 0.24 + life * 0.38,
        this.boilerPos.z,
      )
      const sc = 0.09 + life * 0.15
      sp.scale.set(sc, sc, 1)
      ;(sp.material as SpriteMaterial).opacity = 0.46 * (1 - life)
    }

    let lampAnim = false
    for (const lamp of this.lamps) {
      const target = lamp.on ? 1 : 0
      const cur = this.lampScale.get(lamp.index) ?? 0
      if (Math.abs(cur - target) > 0.01) {
        lampAnim = true
        this.lampScale.set(lamp.index, cur + (target - cur) * Math.min(1, dt * 10))
      } else if (cur !== target) {
        this.lampScale.set(lamp.index, target)
        lampAnim = true
      }
    }
    if (lampAnim) this.refreshLampMatrices()
    return animating || lampAnim
  }

  get curtainMeshRef(): InstancedMesh {
    return this.curtainMesh
  }

  get lampDiscMeshRef(): InstancedMesh {
    return this.lampDiscMesh
  }

  get boilerMeshRef(): Mesh {
    return this.boilerBody
  }

  get luggageSlotMeshRef(): InstancedMesh {
    return this.luggageSlotMesh
  }

  get wcDoorMeshRef(): Mesh {
    return this.wcDoorMesh
  }

  get wcLockMeshRef(): Mesh {
    return this.wcLockMesh
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose()
  }
}
