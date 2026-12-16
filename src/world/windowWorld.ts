/**
 * 窗外动态时空与多地貌世界（坚守移动优先红线：贴窗循环滚动 + 预分配对象池，零运行时 GC）：
 * - 24h 动态大气天空穹顶：随时间流逝实时演化朝霞、晴空云层、金色晚霞与夜晚繁星
 * - 闭合双线高架断面：邻线无砟轨道板 + 双钢轨 + 箱梁护栏 + 完整接触网腕臂与贯通导线 + 连续大地（彻底消除低头穿帮）
 * - 5 大中国典型地貌平滑轮换（支持自动巡礼与手动指定）：
 *   1) 江南水乡（曲线水田/油菜花海/白墙黛瓦村落/垂柳林带）
 *   2) 跨江特大桥（粼粼波光宽阔江面/大型红白斜拉桥主塔与斜拉索扇面/江轮剪影）
 *   3) 翠微丘陵与隧道群（立体起伏近山丘陵/密林/实体混凝土隧道洞门与隧道灯带）
 *   4) 北方麦浪与风电旷野（金黄麦原/叶片实时旋转的白色风力发电机矩阵）
 *   5) 现代都市与枢纽站台（错落摩天楼天际线/夜景万家灯火/蓝色半透明声屏障）
 * - 旅程车速循环：350km/h 巡航 → 减速进站 → 停靠现代流线雨棚高铁站台 → 加速出站
 * - 700km/h 相对速度邻线动车组呼啸会车奇观
 */

import {
  AdditiveBlending,
  BackSide,
  BoxGeometry,
  BufferAttribute,
  type BufferGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DynamicDrawUsage,
  Group,
  InstancedMesh,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  RepeatWrapping,
  SRGBColorSpace,
  Vector3,
} from 'three'
import type { DayNightChannels, RgbTuple } from '../interaction/dayNight'
import { mergeBufferGeometries, roundedBoxGeometry } from './geo'

export type TunnelPhase = 'idle' | 'entering' | 'inside' | 'exiting'
export type BiomeId = 'waterTown' | 'riverBridge' | 'hillsTunnel' | 'windPlains' | 'metroCity'
export type JourneyPhase = 'cruising' | 'approaching' | 'stopped' | 'departing'
export type WeatherMode = 'clear' | 'cloudy' | 'rain'

export const BIOME_ORDER: readonly BiomeId[] = [
  'waterTown',
  'riverBridge',
  'hillsTunnel',
  'windPlains',
  'metroCity',
]

export const BIOME_LABELS: Record<BiomeId, string> = {
  waterTown: '江南水乡',
  riverBridge: '跨江特大桥',
  hillsTunnel: '翠微丘陵',
  windPlains: '风电麦原',
  metroCity: '现代都市',
}

export const WEATHER_LABELS: Record<WeatherMode, string> = {
  clear: '晴朗',
  cloudy: '多云',
  rain: '小雨',
}

/** 完整线路站点序列（始发站 + 5 站，每段区间对应一种典型地貌） */
export const ROUTE_STATIONS: readonly string[] = [
  '始发站',
  '江南新城',
  '云梦泽北',
  '翠微山南',
  '金穗原西',
  '星海枢纽',
]

const STATIONS = ROUTE_STATIONS.slice(1)

const CRUISE_KMH = 350
const KMH_TO_MS = 1 / 3.6
const POLE_SPACING = 48
const POLE_PER_SIDE = 10
const POLE_SPAN = POLE_PER_SIDE * POLE_SPACING
const PIER_SPACING = 38
const PIER_PER_SIDE = 10
const PIER_SPAN = PIER_PER_SIDE * PIER_SPACING
const PROP_SPAN = 460
const AXIS_Y = new Vector3(0, 1, 0)
const AXIS_Z = new Vector3(0, 0, 1)

/**
 * 纯函数：判断对象池槽位是否已从车尾绕回车头前方，仅在绕回时刷新其所属地貌（消除瞬切突变）。
 */
export function advanceSlotBiome(
  slot: { zBase: number; slotBiome: BiomeId; lastCycle: number },
  scrollDist: number,
  span: number,
  targetBiome: BiomeId,
): boolean {
  const cycle = Math.floor((scrollDist - slot.zBase) / span)
  if (cycle !== slot.lastCycle) {
    slot.lastCycle = cycle
    if (slot.slotBiome !== targetBiome) {
      slot.slotBiome = targetBiome
      return true
    }
  }
  return false
}

function tex(canvas: HTMLCanvasElement, repeatX: number, repeatY = 1): CanvasTexture {
  const t = new CanvasTexture(canvas)
  t.wrapS = RepeatWrapping
  t.wrapT = RepeatWrapping
  t.repeat.set(repeatX, repeatY)
  t.colorSpace = SRGBColorSpace
  t.minFilter = LinearMipmapLinearFilter
  t.magFilter = LinearFilter
  t.anisotropy = 2
  return t
}

function canvas2d(w: number, h: number): { c: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const c = document.createElement('canvas')
  c.width = Math.max(8, w)
  c.height = Math.max(8, h)
  const ctx = c.getContext('2d')
  if (!ctx) throw new Error('Canvas2D 不可用')
  return { c, ctx }
}

function rgbCss(rgb: RgbTuple, alpha = 1): string {
  const r = Math.round(Math.max(0, Math.min(1, rgb[0])) * 255)
  const g = Math.round(Math.max(0, Math.min(1, rgb[1])) * 255)
  const b = Math.round(Math.max(0, Math.min(1, rgb[2])) * 255)
  return alpha >= 0.999 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${alpha.toFixed(3)})`
}

/** 有机自然大地纹理（告别马赛克方块：融合蜿蜒河渠、稻田、油菜花带、乡间小路与林地斑块） */
function richTerrainTexture(scale: number): CanvasTexture {
  const w = Math.max(256, Math.round(1024 * scale))
  const h = Math.max(128, Math.round(512 * scale))
  const { c, ctx } = canvas2d(w, h)

  // 自然草甸与农田渐变基底
  const baseGrad = ctx.createLinearGradient(0, 0, 0, h)
  baseGrad.addColorStop(0, '#5a7844')
  baseGrad.addColorStop(0.45, '#729150')
  baseGrad.addColorStop(1, '#647d54')
  ctx.fillStyle = baseGrad
  ctx.fillRect(0, 0, w, h)

  // 有机斜向/不规则农田肌理与金色油菜花/麦田色带
  const patches = ['#7da053', '#96ad5a', '#cbb958', '#688a48', '#89a358', '#d6c15c', '#597a42', '#9fb068']
  const cols = 22
  const rows = 10
  const cw = w / cols
  const ch = h / rows
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < rows; j++) {
      const idx = Math.abs((i * 7 + j * 13) % patches.length)
      ctx.fillStyle = patches[idx] ?? '#7da053'
      const skew = Math.sin(j * 0.8) * cw * 0.25
      ctx.beginPath()
      ctx.moveTo(i * cw + skew, j * ch)
      ctx.lineTo((i + 1) * cw + skew, j * ch)
      ctx.lineTo((i + 1) * cw + skew * 0.6, (j + 1) * ch)
      ctx.lineTo(i * cw + skew * 0.6, (j + 1) * ch)
      ctx.closePath()
      ctx.fill()
      // 柔和深色田埂与灌木边
      ctx.strokeStyle = 'rgba(58, 68, 40, 0.35)'
      ctx.lineWidth = Math.max(1, w / 512)
      ctx.stroke()
    }
  }

  // 蜿蜒水渠与乡间浅灰道路（首尾 y 闭合保证 wrapS 无缝循环）
  ctx.strokeStyle = 'rgba(130, 168, 186, 0.68)'
  ctx.lineWidth = Math.max(4, h * 0.032)
  ctx.beginPath()
  for (let x = 0; x <= w; x += 16) {
    const t = (x / w) * Math.PI * 2
    const y = h * (0.46 + Math.sin(t) * 0.12 + Math.sin(t * 2) * 0.04)
    if (x === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.stroke()

  ctx.strokeStyle = 'rgba(196, 190, 176, 0.72)'
  ctx.lineWidth = Math.max(2.5, h * 0.016)
  ctx.beginPath()
  for (let x = 0; x <= w; x += 16) {
    const t = (x / w) * Math.PI * 2
    const y = h * (0.72 + Math.cos(t) * 0.08)
    if (x === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.stroke()

  return tex(c, 3, 2)
}

/** 宽阔江面波光纹理（跨江特大桥与水乡河湖用） */
function riverWaterTexture(scale: number): CanvasTexture {
  const w = Math.max(256, Math.round(512 * scale))
  const h = Math.max(128, Math.round(256 * scale))
  const { c, ctx } = canvas2d(w, h)
  const g = ctx.createLinearGradient(0, 0, 0, h)
  g.addColorStop(0, '#2b5d75')
  g.addColorStop(0.5, '#3b758c')
  g.addColorStop(1, '#5894a8')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, w, h)

  // 细密水波与阳光粼粼波纹条
  for (let i = 0; i < 420; i++) {
    const x = (i * 67.3) % w
    const y = (i * 31.7) % h
    const len = 8 + (i % 22)
    ctx.fillStyle = i % 4 === 0 ? 'rgba(235, 248, 255, 0.28)' : 'rgba(25, 58, 76, 0.22)'
    ctx.fillRect(x, y, len, 1.8)
  }
  return tex(c, 5, 3)
}

const HILL_PERIOD = 340

/** 五层大气透视连绵群山纹理（尖峰山脊 + 鞍部云雾渐变 + 底部地平线柔化羽化，首尾 2π 严格周期闭合，360° 环绕零断口！） */
function mountainsTexture(scale: number): CanvasTexture {
  const w = Math.max(512, Math.round(1024 * scale))
  const h = Math.max(128, Math.round(256 * scale))
  const { c, ctx } = canvas2d(w, h)
  ctx.clearRect(0, 0, w, h)

  const layers = [
    { topCol: 'rgba(164, 188, 214, 0.52)', botCol: 'rgba(186, 204, 222, 0.28)', ridgeCol: 'rgba(210, 226, 242, 0.35)', base: 0.58, amp: 0.24, f1: 2, f2: 5, f3: 11, phase: 0.4 },
    { topCol: 'rgba(128, 156, 186, 0.72)', botCol: 'rgba(158, 182, 204, 0.46)', ridgeCol: 'rgba(182, 205, 226, 0.32)', base: 0.67, amp: 0.22, f1: 3, f2: 7, f3: 13, phase: 1.6 },
    { topCol: 'rgba(94, 126, 154, 0.86)', botCol: 'rgba(128, 156, 176, 0.65)', ridgeCol: 'rgba(148, 178, 200, 0.28)', base: 0.75, amp: 0.19, f1: 4, f2: 9, f3: 17, phase: 2.9 },
    { topCol: 'rgba(68, 100, 118, 0.94)', botCol: 'rgba(96, 124, 132, 0.82)', ridgeCol: 'rgba(116, 148, 158, 0.24)', base: 0.82, amp: 0.15, f1: 5, f2: 11, f3: 19, phase: 4.2 },
    { topCol: 'rgba(54, 82, 74, 0.98)', botCol: 'rgba(78, 104, 72, 0.94)', ridgeCol: 'rgba(98, 128, 102, 0.2)', base: 0.89, amp: 0.11, f1: 6, f2: 13, f3: 23, phase: 5.5 },
  ]

  const steps = 160
  for (const L of layers) {
    const grad = ctx.createLinearGradient(0, h * (L.base - L.amp), 0, h)
    grad.addColorStop(0, L.topCol)
    grad.addColorStop(0.68, L.botCol)
    grad.addColorStop(0.92, L.botCol)
    grad.addColorStop(1, 'rgba(90, 118, 76, 0)')
    ctx.fillStyle = grad

    const pts: [number, number][] = []
    ctx.beginPath()
    ctx.moveTo(0, h)
    for (let s = 0; s <= steps; s++) {
      const u = s / steps
      const ang = u * Math.PI * 2
      // 锐利山脊包络 (1 - |sin|) + 连绵次级山峦谐波，告别单调圆包且严格周期无缝闭合
      const r1 = 1 - Math.abs(Math.sin(ang * L.f1 + L.phase))
      const r2 = 1 - Math.abs(Math.sin(ang * L.f2 - L.phase * 1.3))
      const wave = 0.5 + 0.5 * Math.cos(ang * L.f3 + L.phase * 0.7)
      const elev = (r1 * 0.56 + r2 * 0.29 + wave * 0.15) * L.amp
      const px = u * w
      const py = h * (L.base - elev)
      pts.push([px, py])
      ctx.lineTo(px, py)
    }
    ctx.lineTo(w, h)
    ctx.closePath()
    ctx.fill()

    // 山脊迎光天际亮边，增强层峦立体纵深感
    ctx.strokeStyle = L.ridgeCol
    ctx.lineWidth = Math.max(1, h / 140)
    ctx.beginPath()
    pts.forEach(([px, py], idx) => {
      if (idx === 0) ctx.moveTo(px, py)
      else ctx.lineTo(px, py)
    })
    ctx.stroke()
  }
  return tex(c, 3, 1)
}

/** 夜间远中景万家灯火、高架车流灯带与城市霓虹窗格 */
function townLightsTexture(scale: number): CanvasTexture {
  const w = Math.max(512, Math.round(1024 * scale))
  const h = Math.max(96, Math.round(160 * scale))
  const { c, ctx } = canvas2d(w, h)
  ctx.fillStyle = '#000000'
  ctx.fillRect(0, 0, w, h)

  // 远处高速公路金色路灯链
  ctx.fillStyle = 'rgba(255, 190, 95, 0.75)'
  for (let x = 0; x < w; x += 8) {
    const y = h * (0.84 + Math.sin((x / w) * Math.PI * 4) * 0.04)
    ctx.fillRect(x, y, 3, 2)
  }

  // 城市高楼发光窗阵与村镇暖黄灯火簇
  const colors = ['#ffd89b', '#fff0d4', '#a8d0ff', '#ffb36b', '#7ce0ff']
  for (let i = 0; i < 160; i++) {
    const cx = ((i * 59.3) % (w - 36)) + 18
    const bh = 14 + (i % 7) * 9
    const bw = 6 + (i % 4) * 4
    const by = h * 0.88 - bh
    for (let wy = by; wy < h * 0.88; wy += 4) {
      for (let wx = cx; wx < cx + bw; wx += 3) {
        if ((wx + wy + i) % 3 === 0) continue
        ctx.fillStyle = colors[(i + wx) % colors.length] ?? '#ffd89b'
        ctx.fillRect(wx, wy, 1.8, 2.2)
      }
    }
  }
  return tex(c, 2, 1)
}

/** 现代高铁双块式无砟轨道与预应力混凝土枕木高精纹理（U 沿横断面 3.4m，V 沿线路纵向循环 64 次 = 8.75m/段 × 14 根枕木 = 0.625m 真实轨枕间距） */
function trackbedTexture(scale: number): CanvasTexture {
  const w = Math.max(128, Math.round(256 * scale))
  const h = Math.max(256, Math.round(512 * scale))
  const { c, ctx } = canvas2d(w, h)

  // 1. 两侧道床碎石路肩与混凝土底座板底色
  ctx.fillStyle = '#63676e'
  ctx.fillRect(0, 0, w, h)
  for (let i = 0; i < 320; i++) {
    const gx = (i * 47.3) % w
    if (gx > w * 0.12 && gx < w * 0.88) continue
    const gy = (i * 83.1) % h
    ctx.fillStyle = i % 2 === 0 ? 'rgba(210,214,220,0.25)' : 'rgba(34,38,44,0.32)'
    ctx.fillRect(gx, gy, 2.5, 2.5)
  }

  // CRTS-III 轨道混凝土承轨底座板 + 中央纵向排水凹槽
  ctx.fillStyle = '#92969d'
  ctx.fillRect(w * 0.11, 0, w * 0.78, h)
  ctx.fillStyle = '#7c8087'
  ctx.fillRect(w * 0.44, 0, w * 0.12, h)

  // 每 7 根枕木一道底座板横向伸缩假缝（CA 砂浆沥青封缝）
  ctx.fillStyle = '#454950'
  ctx.fillRect(w * 0.11, 0, w * 0.78, Math.max(2, h * 0.008))
  ctx.fillRect(w * 0.11, h * 0.5, w * 0.78, Math.max(2, h * 0.008))

  // 2. 14 根预应力混凝土枕木 + 轨下黑色橡胶减振垫 + 铁垫板肩座 + 银亮弹条扣件
  const sleepers = 14
  const pitch = h / sleepers
  const railLeftX = w * (0.5 - 0.72 / 3.4) // x = -0.72m 对应 U
  const railRightX = w * (0.5 + 0.72 / 3.4) // x = +0.72m 对应 U

  for (let i = 0; i < sleepers; i++) {
    const y0 = i * pitch + pitch * 0.2
    const sh = pitch * 0.56

    // 枕木底部投影 AO
    ctx.fillStyle = 'rgba(34, 38, 44, 0.55)'
    ctx.fillRect(w * 0.135, y0 + sh, w * 0.73, pitch * 0.12)

    // 预应力混凝土横枕梁（两端宽翼 + 中部细腰双块式造型）
    ctx.fillStyle = '#b8bcc3'
    ctx.fillRect(w * 0.14, y0, w * 0.29, sh)
    ctx.fillRect(w * 0.57, y0, w * 0.29, sh)
    ctx.fillStyle = '#a3a8b0'
    ctx.fillRect(w * 0.41, y0 + sh * 0.14, w * 0.18, sh * 0.72)

    // 枕木顶面迎光倒角亮线
    ctx.fillStyle = 'rgba(244, 247, 252, 0.52)'
    ctx.fillRect(w * 0.14, y0, w * 0.72, Math.max(1.5, sh * 0.14))

    // 左右钢轨下方的橡胶垫板、铸铁扣件底座与对称 ω 型弹条螺栓
    for (const rx of [railLeftX, railRightX]) {
      // 黑色轨下橡胶垫板
      ctx.fillStyle = '#1c2026'
      ctx.fillRect(rx - w * 0.036, y0 + sh * 0.06, w * 0.072, sh * 0.88)
      // 左右铸铁轨肩与弹条卡扣
      ctx.fillStyle = '#3c434e'
      ctx.fillRect(rx - w * 0.066, y0 + sh * 0.16, w * 0.03, sh * 0.68)
      ctx.fillRect(rx + w * 0.036, y0 + sh * 0.16, w * 0.03, sh * 0.68)
      // 银色高光紧固螺栓帽
      ctx.fillStyle = '#d5dde8'
      ctx.fillRect(rx - w * 0.056, y0 + sh * 0.34, w * 0.014, sh * 0.32)
      ctx.fillRect(rx + w * 0.042, y0 + sh * 0.34, w * 0.014, sh * 0.32)
    }
  }

  const t = tex(c, 1, 64)
  t.anisotropy = 8
  return t
}

/** 隧道混凝土管片衬砌 + 应急照明连续灯带 */
function tunnelTexture(scale: number): CanvasTexture {
  const w = Math.max(256, Math.round(512 * scale))
  const h = Math.max(128, Math.round(256 * scale))
  const { c, ctx } = canvas2d(w, h)
  ctx.fillStyle = '#2b2e34'
  ctx.fillRect(0, 0, w, h)
  for (let i = 0; i < w; i += 16) {
    ctx.fillStyle = 'rgba(14,16,20,0.55)'
    ctx.fillRect(i, 0, 2, h)
    ctx.fillStyle = 'rgba(72,76,84,0.25)'
    ctx.fillRect(i + 2, 0, 6, h)
  }
  // 隧道侧壁暖白与蓝色里程指示灯块
  for (let i = 0; i < 8; i++) {
    const x = (i * w) / 8 + 10
    ctx.fillStyle = '#ffe5b4'
    ctx.fillRect(x, h * 0.19, 18, 4)
    ctx.fillRect(x, h * 0.8, 18, 4)
    if (i % 4 === 0) {
      ctx.fillStyle = '#4da6ff'
      ctx.fillRect(x + 24, h * 0.22, 8, 5)
      ctx.fillRect(x + 24, h * 0.77, 8, 5)
    }
  }
  return tex(c, 9, 1)
}

/** 高铁站台花岗岩地砖 + 明黄安全盲道警示线 */
function platformDeckTexture(): CanvasTexture {
  const { c, ctx } = canvas2d(256, 128)
  ctx.fillStyle = '#9aa0a8'
  ctx.fillRect(0, 0, 256, 128)
  ctx.strokeStyle = 'rgba(65,70,78,0.4)'
  ctx.lineWidth = 2
  for (let x = 0; x < 256; x += 32) {
    ctx.beginPath()
    ctx.moveTo(x, 0)
    ctx.lineTo(x, 128)
    ctx.stroke()
  }
  // 双侧靠轨边缘明黄色盲道警示带
  ctx.fillStyle = '#eab308'
  ctx.fillRect(0, 8, 256, 10)
  ctx.fillRect(0, 110, 256, 10)
  return tex(c, 16, 1)
}

/** 站台深蓝站名牌贴图 */
function stationSignTexture(name: string): CanvasTexture {
  const { c, ctx } = canvas2d(256, 64)
  ctx.fillStyle = '#14366e'
  ctx.fillRect(0, 0, 256, 64)
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 54, 256, 10)
  ctx.fillStyle = '#f8fafc'
  ctx.font = 'bold 26px system-ui, "PingFang SC", sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(`${name}站`, 128, 28)
  const t = new CanvasTexture(c)
  t.colorSpace = SRGBColorSpace
  return t
}

export interface TunnelInfo {
  phase: TunnelPhase
  amount: number
  timer: number
}

function wrap(v: number, span: number): number {
  return ((v % span) + span) % span
}

function approach(cur: number, target: number, rate: number, dt: number): number {
  const step = rate * dt
  if (Math.abs(target - cur) <= step) return target
  return cur + Math.sign(target - cur) * step
}

interface PropSlot {
  side: -1 | 1
  distX: number
  zBase: number
  seed: number
  slotBiome: BiomeId
  lastCycle: number
}

export class WindowWorld {
  group = new Group()
  tunnel: TunnelInfo = { phase: 'idle', amount: 0, timer: 42 }

  /** 实时列车速度（km/h）：出站 0→350，巡航 350，进站 350→0 */
  speedKmh = CRUISE_KMH
  journeyPhase: JourneyPhase = 'cruising'
  currentBiome: BiomeId = 'waterTown'
  biomeMode: BiomeId | 'auto' = 'auto'
  /** 天气模式（晴 / 多云 / 小雨）及平滑过渡权重 0..1 */
  weatherMode: WeatherMode = 'clear'
  rainAmount = 0
  cloudAmount = 0
  /** 对向高铁会车瞬态脉冲 0..1（驱动车体微震与呼啸音效） */
  passingTrainPulse = 0
  /** 到站提示单帧脉冲（供音效合成“叮咚”报站音） */
  stationChimePulse = false
  /** 出站发车风笛单帧脉冲 */
  departHornPulse = false

  private stationIdx = 0
  private legDurationSec = 78
  private journeyTimer = 78 // 巡航约 78s 后首次进站体验，之后每 95s 一站
  private biomeTimer = 34 // 每 ~34s 平滑轮换一种中国地形地貌
  private meetTimer = 26 // 首次对向会车倒计时
  private meetZ = -999
  private meetActive = false
  private stationZ = -999

  private scroll = 0
  private rotorAngle = 0
  private portalZ = 220

  // 动态地貌混合权重 0..1
  private wWater = 0.32
  private wBridge = 0
  private wHills = 0.54
  private wWind = 0
  private wCity = 0

  // 动态天空画布
  private skyCanvas: HTMLCanvasElement
  private skyCtx: CanvasRenderingContext2D
  private skyTex: CanvasTexture
  private lastSkyKey = ''

  // 场景网格引用
  private skyMat: MeshBasicMaterial
  private terrainMat: MeshBasicMaterial
  private waterMat: MeshBasicMaterial
  private waterMesh: Mesh
  private waterShimmerMat: MeshBasicMaterial
  private waterShimmerMesh: Mesh
  private trackMat: MeshBasicMaterial
  private viaductMat: MeshStandardMaterial
  private mountainMat: MeshBasicMaterial
  private mountainMesh: Mesh
  private hillsMat: MeshStandardMaterial
  private hillsMesh: Mesh
  private townMat: MeshBasicMaterial
  private townMesh: Mesh

  private sleeperMesh: InstancedMesh
  private poleMesh: InstancedMesh
  private pierMesh: InstancedMesh
  private bridgeMesh: InstancedMesh
  private barrierMesh: InstancedMesh
  private buildingMesh: InstancedMesh
  private treeMesh: InstancedMesh
  private windTowerMesh: InstancedMesh
  private windRotorMesh: InstancedMesh
  private pylonTowerMesh: InstancedMesh
  private overpassMesh: InstancedMesh
  private overpassLightsMat: MeshBasicMaterial
  private overpassLightsMesh: InstancedMesh

  private tubeMesh: Mesh
  private portalMesh: Mesh
  private tunnelMat: MeshStandardMaterial

  private stationGroup = new Group()
  private stationSignMat: MeshBasicMaterial
  private stationSignTex: CanvasTexture

  private passingTrainGroup = new Group()
  private passingWinMat: MeshBasicMaterial

  private propSlots: PropSlot[] = []
  private treeSlots: PropSlot[] = []
  private windSlots: PropSlot[] = []
  private pylonSlots: PropSlot[] = []
  private propColorsDirty = true

  private mTmp = new Matrix4()
  private mRotor = new Matrix4()
  private posTmp = new Vector3()
  private quatTmp = new Quaternion()
  private quatRotor = new Quaternion()
  private scaleOne = new Vector3(1, 1, 1)
  private scaleTmp = new Vector3(1, 1, 1)
  private tmpColor = new Color()
  private disposables: { dispose(): void }[] = []

  constructor(textureScale: number, public layers: 1 | 2 | 3) {
    // ---- 1. 24h 动态大气天空穹顶（含太阳/月亮柔和光晕）----
    const { c: sc, ctx: sctx } = canvas2d(128, 128)
    this.skyCanvas = sc
    this.skyCtx = sctx
    this.skyTex = new CanvasTexture(sc)
    this.skyTex.wrapS = RepeatWrapping
    this.skyTex.colorSpace = SRGBColorSpace
    this.skyTex.minFilter = LinearFilter
    this.skyTex.magFilter = LinearFilter
    this.disposables.push(this.skyTex)
    this.skyMat = new MeshBasicMaterial({ map: this.skyTex, side: BackSide, fog: false, depthWrite: false })
    this.disposables.push(this.skyMat)
    const dome = new Mesh(new CylinderGeometry(560, 560, 360, 36, 1, true), this.skyMat)
    dome.position.y = 82
    dome.renderOrder = -2
    this.group.add(dome)

    // ---- 2. 双线高架箱梁护栏 + 通信电缆槽 + 本线/邻线无砟轨道底座 + 3D 立体混凝土枕木 + 双层工字钢轨 ----
    const trackTex = trackbedTexture(textureScale)
    this.disposables.push(trackTex)
    this.trackMat = new MeshBasicMaterial({ map: trackTex })
    this.disposables.push(this.trackMat)
    // 左侧并行二线高铁无砟轨道面（中心 x = -4.15）+ 本线无砟轨道面（中心 x = 0，与 ±0.72 钢轨严丝合缝对齐）
    const trackSlabGeo = mergeBufferGeometries([
      new PlaneGeometry(3.4, 560).rotateX(-Math.PI / 2).translate(-4.15, -0.905, 0),
      new PlaneGeometry(3.4, 560).rotateX(-Math.PI / 2).translate(0, -0.905, 0),
    ])
    this.group.add(new Mesh(trackSlabGeo, this.trackMat))

    // 高架箱梁、双侧电缆槽盖板、线间排水沟缘、双层工字钢轨（深灰轨腰轨底 + 银亮打磨轨头）与 4 根接触网导线合并为单批次
    this.viaductMat = new MeshStandardMaterial({ roughness: 0.54, metalness: 0.38, vertexColors: true })
    this.disposables.push(this.viaductMat)
    const tintGeo = (g: BufferGeometry, r: number, gr: number, b: number): BufferGeometry => {
      const cnt = g.attributes.position!.count
      const arr = new Float32Array(cnt * 3)
      for (let i = 0; i < cnt; i++) {
        arr[i * 3] = r
        arr[i * 3 + 1] = gr
        arr[i * 3 + 2] = b
      }
      g.setAttribute('color', new BufferAttribute(arr, 3))
      return g
    }
    const railParts: BufferGeometry[] = [
      // 高架桥两侧混凝土防撞挡墙与通信信号电缆槽盖板
      tintGeo(new BoxGeometry(0.22, 0.44, 560).translate(2.75, -0.72, 0), 0.6, 0.61, 0.63),
      tintGeo(new BoxGeometry(0.24, 0.44, 560).translate(-6.35, -0.72, 0), 0.6, 0.61, 0.63),
      tintGeo(new BoxGeometry(0.68, 0.14, 560).translate(2.26, -0.88, 0), 0.68, 0.7, 0.72),
      tintGeo(new BoxGeometry(0.68, 0.14, 560).translate(-5.86, -0.88, 0), 0.68, 0.7, 0.72),
      // 双线中央线间排水沟混凝土缘石
      tintGeo(new BoxGeometry(0.46, 0.11, 560).translate(-2.075, -0.895, 0), 0.64, 0.66, 0.68),
      // 高架预应力箱梁主梁体
      tintGeo(new BoxGeometry(9.3, 1.35, 560).translate(-1.8, -1.62, 0), 0.54, 0.55, 0.57),
      // 4 根接触网承力索与接触线
      tintGeo(new BoxGeometry(0.018, 0.018, 460).translate(0.1, 4.42, 0), 0.24, 0.26, 0.3),
      tintGeo(new BoxGeometry(0.016, 0.016, 460).translate(0.1, 5.12, 0), 0.24, 0.26, 0.3),
      tintGeo(new BoxGeometry(0.018, 0.018, 460).translate(-4.15, 4.42, 0), 0.24, 0.26, 0.3),
      tintGeo(new BoxGeometry(0.016, 0.016, 460).translate(-4.15, 5.12, 0), 0.24, 0.26, 0.3),
    ]
    // 4 根百米定尺无缝钢轨（深铁灰轨底/轨腰 + 亮银车轮踏面抛光轨头）
    for (const rx of [-4.87, -3.43, -0.72, 0.72]) {
      railParts.push(
        tintGeo(new BoxGeometry(0.14, 0.048, 560).translate(rx, -0.835, 0), 0.28, 0.3, 0.34),
        tintGeo(new BoxGeometry(0.074, 0.092, 560).translate(rx, -0.775, 0), 0.88, 0.91, 0.96),
      )
    }
    this.group.add(new Mesh(mergeBufferGeometries(railParts), this.viaductMat))

    // 3D 立体预应力混凝土枕木与扣件肩台分段池（每段 5.0m 含双线 16 根立体轨枕 = 0.625m 间距，18 段覆盖全列与车头前方 90m）
    const sleeperParts: BufferGeometry[] = []
    for (let s = 0; s < 8; s++) {
      const dz = -2.1875 + s * 0.625
      for (const trackX of [0, -4.15]) {
        // 混凝土轨枕横梁（两端厚实承轨台）
        sleeperParts.push(
          tintGeo(new BoxGeometry(2.44, 0.082, 0.22).translate(trackX, -0.875, dz), 0.73, 0.75, 0.78),
        )
      }
    }
    const sleeperMat = new MeshStandardMaterial({ roughness: 0.86, metalness: 0.08, vertexColors: true })
    this.disposables.push(sleeperMat)
    this.sleeperMesh = new InstancedMesh(mergeBufferGeometries(sleeperParts), sleeperMat, 18)
    this.sleeperMesh.instanceMatrix.setUsage(DynamicDrawUsage)
    this.sleeperMesh.frustumCulled = false
    this.group.add(this.sleeperMesh)

    // ---- 3. 连续闭合大地平面（延展至 960m 直抵远山脚下）+ 宽阔江河水面 + 日落/夜色波光反光带 ----
    const terrTex = richTerrainTexture(textureScale)
    this.disposables.push(terrTex)
    this.terrainMat = new MeshBasicMaterial({ map: terrTex })
    this.disposables.push(this.terrainMat)
    const leftGround = new PlaneGeometry(420, 960)
      .rotateX(-Math.PI / 2)
      .rotateZ(-0.014)
      .translate(-216, -5.8, 0)
    const rightGround = new PlaneGeometry(420, 960)
      .rotateX(-Math.PI / 2)
      .rotateZ(0.014)
      .translate(212, -5.8, 0)
    const underBridgeGround = new PlaneGeometry(16, 960).rotateX(-Math.PI / 2).translate(-2, -7.8, 0)
    this.group.add(new Mesh(mergeBufferGeometries([leftGround, rightGround, underBridgeGround]), this.terrainMat))

    const waterTex = riverWaterTexture(textureScale)
    this.disposables.push(waterTex)
    this.waterMat = new MeshBasicMaterial({
      map: waterTex,
      transparent: true,
      opacity: 0.25,
    })
    this.disposables.push(this.waterMat)
    const waterGeo = new PlaneGeometry(840, 960).rotateX(-Math.PI / 2).translate(0, -5.2, 0)
    this.waterMesh = new Mesh(waterGeo, this.waterMat)
    this.group.add(this.waterMesh)

    // 水面日落金色/夜晚银色波光反射带（叠加混合，仅在有水面且非强阴雨时可见）
    this.waterShimmerMat = new MeshBasicMaterial({
      color: 0xffb868,
      transparent: true,
      opacity: 0,
      blending: AdditiveBlending,
      depthWrite: false,
    })
    this.disposables.push(this.waterShimmerMat)
    const shimmerGeo = mergeBufferGeometries([
      new PlaneGeometry(220, 42).rotateX(-Math.PI / 2).translate(120, -5.05, 0),
      new PlaneGeometry(220, 42).rotateX(-Math.PI / 2).translate(-120, -5.05, 0),
    ])
    this.waterShimmerMesh = new Mesh(shimmerGeo, this.waterShimmerMat)
    this.waterShimmerMesh.visible = false
    this.group.add(this.waterShimmerMesh)

    // ---- 4. 360° 全闭合无尽地平线远景层峦群山环 + 连续视差滚动的双层 3D 立体群山 ----
    const mtnTex = mountainsTexture(textureScale)
    this.disposables.push(mtnTex)
    this.mountainMat = new MeshBasicMaterial({
      map: mtnTex,
      side: BackSide,
      transparent: true,
      depthWrite: false,
    })
    this.disposables.push(this.mountainMat)
    this.mountainMesh = new Mesh(new CylinderGeometry(435, 435, 132, 64, 1, true), this.mountainMat)
    this.mountainMesh.position.y = 40
    this.mountainMesh.renderOrder = -1
    this.group.add(this.mountainMesh)

    // 3D 立体连绵近中景群山网格（3 × 340m = 1020m 无缝周期滚动，彻底告别静态短截假山！）
    this.hillsMat = new MeshStandardMaterial({
      roughness: 0.9,
      metalness: 0.02,
      vertexColors: true,
    })
    this.disposables.push(this.hillsMat)
    this.hillsMesh = new Mesh(this.buildRollingHillsGeometry(), this.hillsMat)
    this.hillsMesh.frustumCulled = false
    this.group.add(this.hillsMesh)

    // 夜间 360° 远中景万家灯火环（中低高档均可享受夜景城市光芒）
    const townTex = townLightsTexture(textureScale)
    this.disposables.push(townTex)
    this.townMat = new MeshBasicMaterial({
      map: townTex,
      side: BackSide,
      transparent: true,
      opacity: 0,
      blending: AdditiveBlending,
      depthWrite: false,
    })
    this.disposables.push(this.townMat)
    this.townMesh = new Mesh(new CylinderGeometry(350, 350, 40, 44, 1, true), this.townMat)
    this.townMesh.position.y = 9.5
    this.group.add(this.townMesh)

    // ---- 5. 完整接触网 H 型钢柱 + 三角斜撑腕臂 + 绝缘子 + 铁路公里标牌 ----
    const mastGeo = mergeBufferGeometries([
      new BoxGeometry(0.18, 7.6, 0.22).translate(0, 3.0, 0), // H 型主立柱
      new BoxGeometry(2.85, 0.08, 0.08).translate(-1.42, 5.15, 0), // 平腕臂
      new BoxGeometry(2.95, 0.065, 0.065).rotateZ(-0.34).translate(-1.38, 5.65, 0), // 斜拉定位臂
      new CylinderGeometry(0.08, 0.08, 0.36, 8).rotateZ(Math.PI / 2).translate(-0.32, 5.15, 0), // 棒式绝缘子
      new CylinderGeometry(0.08, 0.08, 0.36, 8).rotateZ(Math.PI / 2).translate(-0.32, 6.02, 0),
      new BoxGeometry(0.05, 0.72, 0.05).translate(-2.45, 4.78, 0), // 定位吊弦杆
      new BoxGeometry(0.06, 0.42, 0.32).translate(-0.14, 1.55, 0), // 沿线白蓝公里/百米标牌（0 新增 Draw Call）
    ])
    const poleMat = new MeshStandardMaterial({ color: 0x626870, roughness: 0.55, metalness: 0.45 })
    this.disposables.push(poleMat)
    this.poleMesh = new InstancedMesh(mastGeo, poleMat, POLE_PER_SIDE * 2)
    this.poleMesh.frustumCulled = false
    this.group.add(this.poleMesh)

    // ---- 6. 高架双柱 T 型混凝土桥墩 ----
    const pierGeo = mergeBufferGeometries([
      roundedBoxGeometry(1.5, 13, 1.3, 0.18, 1).translate(0, -8.8, 0),
      new BoxGeometry(2.6, 1.1, 1.6).translate(0, -2.5, 0), // 墩帽盖梁
    ])
    const pierMat = new MeshStandardMaterial({ color: 0x8a8c8e, roughness: 0.85 })
    this.disposables.push(pierMat)
    this.pierMesh = new InstancedMesh(pierGeo, pierMat, PIER_PER_SIDE * 2)
    this.pierMesh.frustumCulled = false
    this.group.add(this.pierMesh)

    // ---- 7. 跨江特大桥：大型斜拉桥索塔与扇形斜拉钢索束（riverBridge 地貌专属）----
    const pylonParts = [
      new BoxGeometry(1.5, 42, 1.8).translate(0, 14, 0), // 宏伟主索塔立柱
      new BoxGeometry(1.8, 1.6, 2.2).translate(0, 27, 0), // 塔冠装饰横箍
    ]
    // 左右两侧扇形辐射斜拉钢索 × 8 根
    for (const dir of [-1, 1]) {
      for (let c = 1; c <= 4; c++) {
        const spanZ = c * 14
        const topY = 22 + c * 2.8
        const len = Math.hypot(spanZ, topY + 0.5)
        const ang = Math.atan2(spanZ, topY + 0.5) * dir
        pylonParts.push(
          new BoxGeometry(0.07, len, 0.07)
            .rotateX(ang)
            .translate(0, (topY - 0.5) / 2, (dir * spanZ) / 2),
        )
      }
    }
    const bridgeMat = new MeshStandardMaterial({ color: 0xd9483b, roughness: 0.48, metalness: 0.25 })
    this.disposables.push(bridgeMat)
    this.bridgeMesh = new InstancedMesh(mergeBufferGeometries(pylonParts), bridgeMat, 6)
    this.bridgeMesh.frustumCulled = false
    this.bridgeMesh.visible = false
    this.group.add(this.bridgeMesh)

    // ---- 8. 城市段现代通透低矮桥面护栏（顶高 y ≈ -0.18，低于窗台绝不遮挡都市天际线与风景）----
    const barrierGeo = mergeBufferGeometries([
      new BoxGeometry(0.08, 0.48, 0.1).translate(0, 0.18, -1.9), // 矮立柱
      new BoxGeometry(0.04, 0.22, 3.8).translate(0, 0.16, 0), // 宝蓝低矮装饰护板
      new BoxGeometry(0.07, 0.05, 3.92).translate(0, 0.39, 0), // 顶部通透横扶手栏杆
    ])
    const barrierMat = new MeshStandardMaterial({
      color: 0x3b76b8,
      transparent: true,
      opacity: 0.58,
      roughness: 0.22,
      metalness: 0.35,
    })
    this.disposables.push(barrierMat)
    this.barrierMesh = new InstancedMesh(barrierGeo, barrierMat, 28)
    this.barrierMesh.frustumCulled = false
    this.barrierMesh.visible = false
    this.group.add(this.barrierMesh)

    // ---- 9. 多地貌复用 3D 建筑/民居/白色大棚/江轮对象池 & 林木对象池 & 旋转风电机组 ----
    const bldgCount = 44
    for (let i = 0; i < bldgCount; i++) {
      this.propSlots.push({
        side: i % 2 === 0 ? 1 : -1,
        distX: 22 + ((i * 19) % 78),
        zBase: (i / bldgCount) * PROP_SPAN,
        seed: i,
        slotBiome: this.currentBiome,
        lastCycle: Math.floor(-((i / bldgCount) * PROP_SPAN) / PROP_SPAN),
      })
    }
    // 坡屋顶+方体组合几何：矮缩放=白墙黛瓦江南民居；宽白矮=白色蔬菜大棚；扁长=江面货轮；高耸=现代写字楼
    const bldgGeo = mergeBufferGeometries([
      new BoxGeometry(1, 1, 1).translate(0, 0.5, 0),
      new ConeGeometry(0.76, 0.28, 4).rotateY(Math.PI / 4).translate(0, 1.14, 0),
    ])
    const bldgMat = new MeshStandardMaterial({ roughness: 0.75, metalness: 0.15 })
    this.disposables.push(bldgMat)
    this.buildingMesh = new InstancedMesh(bldgGeo, bldgMat, bldgCount)
    this.buildingMesh.instanceMatrix.setUsage(DynamicDrawUsage)
    this.buildingMesh.frustumCulled = false
    this.group.add(this.buildingMesh)

    const treeCount = 56
    for (let i = 0; i < treeCount; i++) {
      this.treeSlots.push({
        side: i % 2 === 0 ? 1 : -1,
        distX: 15 + ((i * 23) % 64),
        zBase: (i / treeCount) * PROP_SPAN,
        seed: i,
        slotBiome: this.currentBiome,
        lastCycle: Math.floor(-((i / treeCount) * PROP_SPAN) / PROP_SPAN),
      })
    }
    const treeGeo = mergeBufferGeometries([
      new CylinderGeometry(0.16, 0.24, 1.8, 6).translate(0, 0.9, 0),
      new ConeGeometry(1.5, 3.6, 7).translate(0, 3.2, 0),
      new ConeGeometry(1.2, 2.8, 7).translate(0, 4.7, 0),
    ])
    const treeMat = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 })
    this.disposables.push(treeMat)
    this.treeMesh = new InstancedMesh(treeGeo, treeMat, treeCount)
    this.treeMesh.instanceMatrix.setUsage(DynamicDrawUsage)
    this.treeMesh.frustumCulled = false
    const treePalette = [0x3d6b35, 0x4d7c42, 0x2f5a30, 0x5d8a47]
    for (let i = 0; i < treeCount; i++) {
      this.treeMesh.setColorAt(i, this.tmpColor.setHex(treePalette[i % treePalette.length]!))
    }
    if (this.treeMesh.instanceColor) this.treeMesh.instanceColor.needsUpdate = true
    this.group.add(this.treeMesh)

    // 风力发电机组（塔筒 + 实时旋转三叶风轮）
    const windCount = 16
    for (let i = 0; i < windCount; i++) {
      this.windSlots.push({
        side: i % 2 === 0 ? 1 : -1,
        distX: 36 + ((i * 29) % 85),
        zBase: (i / windCount) * PROP_SPAN,
        seed: i,
        slotBiome: this.currentBiome,
        lastCycle: 0,
      })
    }
    const windMat = new MeshStandardMaterial({ color: 0xf0f3f7, roughness: 0.42, metalness: 0.2 })
    this.disposables.push(windMat)
    const towerGeo = mergeBufferGeometries([
      new CylinderGeometry(0.45, 1.15, 34, 8).translate(0, 17, 0),
      roundedBoxGeometry(1.4, 1.5, 3.2, 0.3, 1).translate(0, 34.4, 0), // 机舱
    ])
    this.windTowerMesh = new InstancedMesh(towerGeo, windMat, windCount)
    this.windTowerMesh.instanceMatrix.setUsage(DynamicDrawUsage)
    this.windTowerMesh.frustumCulled = false

    const blade1 = new BoxGeometry(0.42, 14.5, 0.14).translate(0, 7.25, 0)
    const blade2 = blade1.clone().rotateZ((Math.PI * 2) / 3)
    const blade3 = blade1.clone().rotateZ(-(Math.PI * 2) / 3)
    const hub = new ConeGeometry(0.75, 1.6, 8).rotateX(Math.PI / 2).translate(0, 0, 0.6)
    this.windRotorMesh = new InstancedMesh(mergeBufferGeometries([hub, blade1, blade2, blade3]), windMat, windCount)
    this.windRotorMesh.instanceMatrix.setUsage(DynamicDrawUsage)
    this.windRotorMesh.frustumCulled = false
    this.group.add(this.windTowerMesh, this.windRotorMesh)

    // ---- 9b. 中国高铁沿线特征：远景高压输电铁塔 + 跨线公路立交桥（含夜间移动车灯流）----
    const pylonCount = 10
    for (let i = 0; i < pylonCount; i++) {
      this.pylonSlots.push({
        side: i % 2 === 0 ? 1 : -1,
        distX: 52 + ((i * 23) % 58),
        zBase: (i / pylonCount) * PROP_SPAN,
        seed: i,
        slotBiome: this.currentBiome,
        lastCycle: 0,
      })
    }
    const hvTowerGeo = mergeBufferGeometries([
      new CylinderGeometry(0.35, 1.8, 28, 4).rotateY(Math.PI / 4).translate(0, 14, 0), // 塔身
      new BoxGeometry(11.5, 0.45, 0.55).translate(0, 22, 0), // 下横担
      new BoxGeometry(8.5, 0.42, 0.5).translate(0, 26.2, 0), // 上横担
      new ConeGeometry(1.1, 3.2, 4).rotateY(Math.PI / 4).translate(0, 29.6, 0), // 避雷针尖
    ])
    const hvTowerMat = new MeshStandardMaterial({ color: 0x707882, roughness: 0.65, metalness: 0.35 })
    this.disposables.push(hvTowerMat)
    this.pylonTowerMesh = new InstancedMesh(hvTowerGeo, hvTowerMat, pylonCount)
    this.pylonTowerMesh.instanceMatrix.setUsage(DynamicDrawUsage)
    this.pylonTowerMesh.frustumCulled = false
    this.group.add(this.pylonTowerMesh)

    // 跨线公路立交桥（横跨双线铁路上方 y ≈ 8.2m，绝不与接触网干涉）
    const overpassGeo = mergeBufferGeometries([
      new BoxGeometry(88, 1.25, 9.5).translate(-2, 8.6, 0), // 公路主桥面箱梁
      new BoxGeometry(88, 0.65, 0.25).translate(-2, 9.5, 4.6), // 护栏
      new BoxGeometry(88, 0.65, 0.25).translate(-2, 9.5, -4.6),
      new BoxGeometry(1.6, 15, 1.8).translate(11, 0.8, 0), // 右桥墩
      new BoxGeometry(1.6, 15, 1.8).translate(-15, 0.8, 0), // 左桥墩
    ])
    const overpassMat = new MeshStandardMaterial({ color: 0x8e939a, roughness: 0.82 })
    this.disposables.push(overpassMat)
    this.overpassMesh = new InstancedMesh(overpassGeo, overpassMat, 2)
    this.overpassMesh.instanceMatrix.setUsage(DynamicDrawUsage)
    this.overpassMesh.frustumCulled = false
    this.group.add(this.overpassMesh)

    // 立交桥夜间移动红白车灯流贴图（仅夜间可见）
    const { c: tc, ctx: tctx } = canvas2d(256, 16)
    tctx.fillStyle = '#000000'
    tctx.fillRect(0, 0, 256, 16)
    for (let x = 0; x < 256; x += 28) {
      tctx.fillStyle = '#fff3cc'
      tctx.fillRect(x, 3, 7, 3)
      tctx.fillStyle = '#ff3b30'
      tctx.fillRect((x + 14) % 256, 10, 7, 3)
    }
    const trafficTex = tex(tc, 3, 1)
    this.disposables.push(trafficTex)
    this.overpassLightsMat = new MeshBasicMaterial({
      map: trafficTex,
      transparent: true,
      opacity: 0,
      blending: AdditiveBlending,
      depthWrite: false,
    })
    this.disposables.push(this.overpassLightsMat)
    const ovLightGeo = mergeBufferGeometries([
      new PlaneGeometry(86, 0.7).translate(-2, 9.65, 4.82),
      new PlaneGeometry(86, 0.7).rotateY(Math.PI).translate(-2, 9.65, -4.82),
    ])
    this.overpassLightsMesh = new InstancedMesh(ovLightGeo, this.overpassLightsMat, 2)
    this.overpassLightsMesh.instanceMatrix.setUsage(DynamicDrawUsage)
    this.overpassLightsMesh.frustumCulled = false
    this.overpassLightsMesh.visible = false
    this.group.add(this.overpassLightsMesh)

    // ---- 10. 现代高铁枢纽站台 + 流线型白色鸥翼雨棚 + 站名牌 + 候车乘客与引导屏 ----
    this.stationSignTex = stationSignTexture(STATIONS[0]!)
    this.stationSignMat = new MeshBasicMaterial({ map: this.stationSignTex })
    this.disposables.push(this.stationSignTex, this.stationSignMat)
    this.buildStationPlatform()
    this.stationGroup.visible = false
    this.group.add(this.stationGroup)

    // ---- 11. 邻线 700km/h 相对速度交会动车组（流线车头 + 金红飘带 + 发光客窗）----
    this.passingWinMat = new MeshBasicMaterial({ color: 0xffe6b8 })
    this.disposables.push(this.passingWinMat)
    this.buildPassingTrain()
    this.passingTrainGroup.visible = false
    this.group.add(this.passingTrainGroup)

    // ---- 12. 实体混凝土隧道洞门 + 隧道衬砌管 ----
    const tunTex = tunnelTexture(textureScale)
    this.disposables.push(tunTex)
    this.tunnelMat = new MeshStandardMaterial({
      map: tunTex,
      side: BackSide,
      transparent: true,
      opacity: 0,
      roughness: 0.88,
    })
    this.disposables.push(this.tunnelMat)
    this.tubeMesh = new Mesh(new CylinderGeometry(8.2, 8.2, 210, 22, 1, true), this.tunnelMat)
    this.tubeMesh.rotation.x = Math.PI / 2
    this.tubeMesh.position.x = -1.8
    this.tubeMesh.visible = false
    this.group.add(this.tubeMesh)

    const portalGeo = mergeBufferGeometries([
      new BoxGeometry(4.2, 14, 6).translate(5.8, 3.5, 0),
      new BoxGeometry(4.2, 14, 6).translate(-9.4, 3.5, 0),
      new BoxGeometry(19.4, 5.5, 6).translate(-1.8, 9.2, 0),
    ])
    const portalMat = new MeshStandardMaterial({ color: 0x6c7075, roughness: 0.9 })
    this.disposables.push(portalMat)
    this.portalMesh = new Mesh(portalGeo, portalMat)
    this.portalMesh.visible = false
    this.group.add(this.portalMesh)

    this.setLayers(layers)
  }

  /**
   * 构建双层远近交错、带山脊光影与大气青黛透视色的 3D 连绵群山（3 × 340m = 1020m 严格周期无缝网格）：
   * - 第一重（近中景翠微麓山 x = ±76..158m）：起伏苍翠林山，丰富近窗层次；
   * - 第二重（中远景巍峨主峰群 x = ±148..318m）：尖峰山脊包络最高隆起 ~52m，山腰融入青蓝云雾与 360° 远山环浑然一体；
   * - 全程随列车速度按 0.46x 视差向后连续滚动并按 340m 周期无感绕回，彻底消除“短短一截静态假山”！
   */
  private buildRollingHillsGeometry(): ReturnType<typeof mergeBufferGeometries> {
    const parts: BufferGeometry[] = []
    const totalLen = HILL_PERIOD * 3 // 1020m（覆盖前后各 >450m 视野）
    const halfLen = totalLen / 2

    for (const side of [-1, 1] as const) {
      // 第一重：近中景翠微丘陵带（宽 84m，中心 x = ±116m）
      const near = new PlaneGeometry(84, totalLen, 8, 48)
      near.rotateX(-Math.PI / 2)
      const nPos = near.attributes.position as BufferAttribute
      const nCol = new Float32Array(nPos.count * 3)
      for (let i = 0; i < nPos.count; i++) {
        const lx = nPos.getX(i) // -42..+42
        const lz = nPos.getZ(i) // -510..+510
        const uX = (lx + 42) / 84
        const xProfile = Math.sin(uX * Math.PI)
        // 两端极远处（|lz| > 410m）平缓融入大地，消除远端硬边
        const endTaper = Math.abs(lz) > 410 ? Math.max(0, 1 - (Math.abs(lz) - 410) / 100) : 1
        const zAng = (lz / HILL_PERIOD) * Math.PI * 2
        const r1 = 1 - Math.abs(Math.sin(zAng * 2 + side * 0.7))
        const r2 = 1 - Math.abs(Math.sin(zAng * 5 - side * 1.1))
        const wave = 0.5 + 0.5 * Math.cos(zAng * 9 + side * 0.4)
        const h = (r1 * 0.52 + r2 * 0.31 + wave * 0.17) * xProfile * endTaper * 24.0
        nPos.setY(i, h - 5.8)
        nPos.setX(i, lx + side * 116)

        // 迎光坡面明暗 + 山谷深翠 AO
        const slopeLight = 0.5 + 0.22 * Math.cos(zAng * 2 + side * 0.7)
        const alt = Math.min(1, h / 22)
        nCol[i * 3] = 0.24 + alt * 0.22 + slopeLight * 0.08
        nCol[i * 3 + 1] = 0.36 + alt * 0.28 + slopeLight * 0.1
        nCol[i * 3 + 2] = 0.24 + alt * 0.22 + slopeLight * 0.06
      }
      near.setAttribute('color', new BufferAttribute(nCol, 3))
      near.computeVertexNormals()
      parts.push(near)

      // 第二重：中远景巍峨青黛主山脉（宽 170m，中心 x = ±232m，最高峰 ~52m）
      const far = new PlaneGeometry(170, totalLen, 10, 52)
      far.rotateX(-Math.PI / 2)
      const fPos = far.attributes.position as BufferAttribute
      const fCol = new Float32Array(fPos.count * 3)
      for (let i = 0; i < fPos.count; i++) {
        const lx = fPos.getX(i) // -85..+85
        const lz = fPos.getZ(i)
        const uX = (lx + 85) / 170
        const xProfile = Math.pow(Math.sin(uX * Math.PI), 0.82)
        const endTaper = Math.abs(lz) > 400 ? Math.max(0, 1 - (Math.abs(lz) - 400) / (halfLen - 400)) : 1
        const zAng = (lz / HILL_PERIOD) * Math.PI * 2
        const p1 = 1 - Math.abs(Math.sin(zAng * 1 + side * 1.4 + 0.6))
        const p2 = 1 - Math.abs(Math.sin(zAng * 3 - side * 0.9))
        const p3 = 1 - Math.abs(Math.cos(zAng * 7 + side * 0.5))
        const h = (p1 * 0.54 + p2 * 0.3 + p3 * 0.16) * xProfile * endTaper * 54.0
        fPos.setY(i, h - 6.0)
        fPos.setX(i, lx + side * 232)

        // 大气青蓝透视着色：山脚苍绿 → 山腰青黛 → 峰顶云雾淡蓝灰
        const alt = Math.min(1, h / 46)
        const ridgeSun = 0.45 + 0.25 * Math.sin(zAng * 3 - side * 0.9)
        fCol[i * 3] = 0.25 + alt * 0.28 + ridgeSun * 0.08
        fCol[i * 3 + 1] = 0.35 + alt * 0.31 + ridgeSun * 0.09
        fCol[i * 3 + 2] = 0.34 + alt * 0.38 + ridgeSun * 0.1
      }
      far.setAttribute('color', new BufferAttribute(fCol, 3))
      far.computeVertexNormals()
      parts.push(far)
    }
    return mergeBufferGeometries(parts)
  }

  /** 构建现代高铁枢纽站台、流线型鸥翼雨棚、候车乘客剪影与电子车次引导屏 */
  private buildStationPlatform(): void {
    const deckTex = platformDeckTexture()
    const deckMat = new MeshStandardMaterial({ map: deckTex, roughness: 0.72 })
    const canopyMat = new MeshStandardMaterial({ color: 0xedeff2, roughness: 0.45, metalness: 0.3 })
    const lightMat = new MeshBasicMaterial({ color: 0xfff3d6 })
    this.disposables.push(deckTex, deckMat, canopyMat, lightMat)

    // 右侧本线站台（x ∈ [2.25, 10.6]）与左侧对向站台（x ∈ [-14.6, -6.25]）
    const deckGeo = mergeBufferGeometries([
      new BoxGeometry(8.3, 1.35, 320).translate(6.4, -0.35, 0),
      new BoxGeometry(8.3, 1.35, 320).translate(-10.4, -0.35, 0),
    ])
    this.stationGroup.add(new Mesh(deckGeo, deckMat))

    const canopyParts: BufferGeometry[] = [
      // 右侧鸥翼斜挑雨棚顶盖 + 左侧雨棚顶盖
      new BoxGeometry(9.2, 0.28, 320).rotateZ(0.08).translate(6.4, 4.65, 0),
      new BoxGeometry(9.2, 0.28, 320).rotateZ(-0.08).translate(-10.4, 4.65, 0),
    ]
    const lampParts: BufferGeometry[] = []
    const signParts: BufferGeometry[] = []
    for (let sz = -140; sz <= 140; sz += 20) {
      // Y 型双分叉现代钢结构雨棚立柱
      canopyParts.push(
        new CylinderGeometry(0.24, 0.3, 4.8, 10).translate(6.2, 2.1, sz),
        new CylinderGeometry(0.24, 0.3, 4.8, 10).translate(-10.2, 2.1, sz),
      )
      // 站台暖白条形照明灯与立柱深蓝站名牌
      lampParts.push(
        new BoxGeometry(0.35, 0.08, 6.5).translate(4.6, 4.42, sz),
        new BoxGeometry(0.35, 0.08, 6.5).translate(-8.6, 4.42, sz),
      )
      if (sz % 40 === 0) {
        signParts.push(
          new BoxGeometry(0.12, 0.62, 2.4).translate(5.2, 2.55, sz),
          new BoxGeometry(0.12, 0.62, 2.4).translate(-9.2, 2.55, sz),
        )
      }
    }
    this.stationGroup.add(
      new Mesh(mergeBufferGeometries(canopyParts), canopyMat),
      new Mesh(mergeBufferGeometries(lampParts), lightMat),
      new Mesh(mergeBufferGeometries(signParts), this.stationSignMat),
    )

    // 站台候车乘客低面数剪影（仅进站停靠时可见 = 巡航期 0 Draw Call）
    const personGeo = mergeBufferGeometries([
      new CylinderGeometry(0.16, 0.14, 0.82, 6).translate(0, 0.41, 0), // 下肢
      new CylinderGeometry(0.2, 0.17, 0.62, 6).translate(0, 1.12, 0), // 躯干
      new CylinderGeometry(0.11, 0.11, 0.24, 6).translate(0, 1.56, 0), // 头部
    ])
    const personMat = new MeshStandardMaterial({ roughness: 0.85, metalness: 0.05 })
    this.disposables.push(personMat)
    const pCount = 28
    const passengers = new InstancedMesh(personGeo, personMat, pCount)
    const pColors = [0x2b3a4a, 0x4a5568, 0x3b4d3e, 0x5c3e32, 0x6b7280, 0x293548]
    const q = new Quaternion()
    const m = new Matrix4()
    for (let i = 0; i < pCount; i++) {
      const side = i % 2 === 0 ? 1 : -1
      const px = side === 1 ? 3.8 + (i % 4) * 0.65 : -7.8 - (i % 4) * 0.65
      const pz = -95 + i * 7.2 + ((i * 13) % 5)
      const hScale = 0.92 + (i % 4) * 0.06
      q.setFromAxisAngle(AXIS_Y, side === 1 ? -Math.PI / 2 : Math.PI / 2)
      m.compose(this.posTmp.set(px, 0.32, pz), q, this.scaleTmp.set(1, hScale, 1))
      passengers.setMatrixAt(i, m)
      passengers.setColorAt(i, this.tmpColor.setHex(pColors[i % pColors.length]!))
    }
    passengers.instanceMatrix.needsUpdate = true
    if (passengers.instanceColor) passengers.instanceColor.needsUpdate = true
    this.stationGroup.add(passengers)

    // 悬吊电子车次引导屏（每 60m 一块）
    const { c: gc, ctx: gctx } = canvas2d(256, 64)
    gctx.fillStyle = '#0a1220'
    gctx.fillRect(0, 0, 256, 64)
    gctx.strokeStyle = '#3b82f6'
    gctx.lineWidth = 3
    gctx.strokeRect(2, 2, 252, 60)
    gctx.fillStyle = '#38bdf8'
    gctx.font = 'bold 20px system-ui, "PingFang SC", sans-serif'
    gctx.fillText('G102 次  开往 星海枢纽', 14, 28)
    gctx.fillStyle = '#fbbf24'
    gctx.font = '16px system-ui, "PingFang SC", sans-serif'
    gctx.fillText('05车厢  请有序乘降', 14, 52)
    const guideTex = new CanvasTexture(gc)
    guideTex.colorSpace = SRGBColorSpace
    const guideMat = new MeshBasicMaterial({ map: guideTex })
    this.disposables.push(guideTex, guideMat)
    const guideParts: BufferGeometry[] = []
    for (const gz of [-60, 0, 60]) {
      guideParts.push(
        new BoxGeometry(0.12, 0.52, 2.2).translate(4.2, 3.65, gz),
        new BoxGeometry(0.12, 0.52, 2.2).translate(-8.2, 3.65, gz),
      )
    }
    this.stationGroup.add(new Mesh(mergeBufferGeometries(guideParts), guideMat))
  }

  /** 构建邻线（x = -4.15）对向高速会车动车组模型（64m 流线型编组） */
  private buildPassingTrain(): void {
    const bodyMat = new MeshStandardMaterial({ color: 0xefede8, roughness: 0.25, metalness: 0.25 })
    const stripeMat = new MeshStandardMaterial({ color: 0xc2252b, roughness: 0.3, metalness: 0.3 })
    this.disposables.push(bodyMat, stripeMat)

    const bodyGeo = mergeBufferGeometries([
      roundedBoxGeometry(3.26, 3.65, 54, 0.55, 2).translate(0, 1.05, 0),
      // 前后流线子弹头鼻锥
      new ConeGeometry(1.62, 7.5, 12).rotateX(Math.PI / 2).scale(1, 0.88, 1).translate(0, 0.62, 30.5),
      new ConeGeometry(1.62, 7.5, 12).rotateX(-Math.PI / 2).scale(1, 0.88, 1).translate(0, 0.62, -30.5),
    ])
    const stripeGeo = new BoxGeometry(3.31, 0.36, 55).translate(0, 1.28, 0)
    const winGeo = new BoxGeometry(3.33, 0.72, 50).translate(0, 1.42, 0)

    this.passingTrainGroup.position.x = -4.15
    this.passingTrainGroup.add(
      new Mesh(bodyGeo, bodyMat),
      new Mesh(stripeGeo, stripeMat),
      new Mesh(winGeo, this.passingWinMat),
    )
  }

  get currentStation(): string {
    return ROUTE_STATIONS[this.stationIdx % ROUTE_STATIONS.length] ?? '始发站'
  }

  get nextStation(): string {
    return STATIONS[this.stationIdx % STATIONS.length] ?? '江南新城'
  }

  /** 当前所处区间索引 0..4（对应 5 段地貌与 6 座车站） */
  get routeLegIndex(): number {
    return this.stationIdx % STATIONS.length
  }

  /** 本趟完整线路进度 0..1（供 HUD 微缩线路图展示） */
  get routeProgress(): number {
    const leg = this.routeLegIndex
    const legSpan = Math.max(1, this.legDurationSec)
    let inLeg: number
    if (this.journeyPhase === 'cruising') {
      inLeg = Math.max(0, Math.min(0.85, 1 - this.journeyTimer / legSpan))
    } else if (this.journeyPhase === 'approaching') {
      inLeg = 0.85 + Math.max(0, Math.min(0.15, (1 - this.stationZ / 340) * 0.15))
    } else if (this.journeyPhase === 'stopped') {
      inLeg = 1
    } else {
      inLeg = 0.04
    }
    return Math.max(0, Math.min(1, (leg + inLeg) / STATIONS.length))
  }

  get biomeLabel(): string {
    if (this.tunnel.amount > 0.45) return '穿山隧道'
    if (this.journeyPhase !== 'cruising' && this.stationGroup.visible) return `${this.nextStation}站`
    return BIOME_LABELS[this.currentBiome]
  }

  /** 画质档变化时按档位分级实例化数量（Phase D1：mid 档减半远景实例数，low 档关闭 3D 散景）。 */
  setLayers(n: 1 | 2 | 3): void {
    this.layers = n
    this.sleeperMesh.visible = n >= 2
    this.sleeperMesh.count = n === 1 ? 0 : n === 2 ? 14 : 18
    this.hillsMesh.visible = n >= 2
    this.buildingMesh.visible = n >= 2
    this.treeMesh.visible = n >= 2
    this.pylonTowerMesh.visible = n >= 2
    this.overpassMesh.visible = n >= 2

    this.buildingMesh.count = n === 1 ? 0 : n === 2 ? 24 : this.propSlots.length
    this.treeMesh.count = n === 1 ? 0 : n === 2 ? 30 : this.treeSlots.length
    const windCount = n === 1 ? 0 : n === 2 ? 10 : this.windSlots.length
    this.windTowerMesh.count = windCount
    this.windRotorMesh.count = windCount
    this.pylonTowerMesh.count = n >= 3 ? this.pylonSlots.length : 0
    this.pylonTowerMesh.visible = n >= 3
  }

  /** 手动选择窗外地貌或恢复自动巡礼。 */
  setBiome(mode: BiomeId | 'auto'): void {
    this.biomeMode = mode
    if (mode !== 'auto') {
      this.currentBiome = mode
      this.biomeTimer = 40
    }
  }

  /** 切换窗外天气（晴朗 / 多云 / 小雨）。 */
  setWeather(mode: WeatherMode): void {
    this.weatherMode = mode
  }

  /** 立即触发前方进站停靠流程（菜单快捷体验或旅程循环自动调用）。 */
  triggerStationStop(): void {
    if (this.journeyPhase !== 'cruising' || this.tunnel.phase !== 'idle') return
    this.refreshStationSign(this.nextStation)
    this.journeyPhase = 'approaching'
    this.stationZ = 340
  }

  private refreshStationSign(name: string): void {
    const nextTex = stationSignTexture(name)
    this.stationSignMat.map = nextTex
    this.stationSignMat.needsUpdate = true
    this.stationSignTex.dispose()
    this.stationSignTex = nextTex
  }

  /** 按 24h 天空通道 + 天气状态重绘大气渐变、太阳/月亮光盘、云层与星点（仅变化超阈值时触发）。 */
  private updateSkyCanvas(ch: DayNightChannels, tunnelAmt: number): void {
    const dim = 1 - tunnelAmt * 0.95
    const cloudQ = Math.round(this.cloudAmount * 10)
    const rainQ = Math.round(this.rainAmount * 10)
    const sunElevQ = Math.round(ch.sunElevation * 16)
    const sunAzQ = Math.round(ch.sunAzimuth * 12)
    const key =
      `${Math.round(ch.skyTop[0] * 40)},${Math.round(ch.skyTop[1] * 40)},${Math.round(ch.skyTop[2] * 40)}|` +
      `${Math.round(ch.skyHorizon[0] * 40)},${Math.round(ch.skyHorizon[1] * 40)},${Math.round(ch.skyHorizon[2] * 40)}|` +
      `${Math.round(dim * 30)}|${Math.round(ch.stars * 10)}|${cloudQ}|${rainQ}|${sunElevQ}|${sunAzQ}`
    if (key === this.lastSkyKey) return
    this.lastSkyKey = key

    const ctx = this.skyCtx
    const w = this.skyCanvas.width
    const h = this.skyCanvas.height

    // 阴天/小雨向柔和灰青色调偏移
    const overcast = Math.min(1, this.cloudAmount * 0.65 + this.rainAmount * 0.45)
    const tintSky = (rgb: RgbTuple, grayR: number, grayG: number, grayB: number): RgbTuple => [
      (rgb[0] * (1 - overcast * 0.58) + grayR * overcast * 0.58) * dim,
      (rgb[1] * (1 - overcast * 0.52) + grayG * overcast * 0.52) * dim,
      (rgb[2] * (1 - overcast * 0.45) + grayB * overcast * 0.45) * dim,
    ]
    const baseLum = Math.max(0.08, 0.55 * (1 - ch.stars * 0.8))
    const top = tintSky(ch.skyTop, baseLum * 0.72, baseLum * 0.8, baseLum * 0.88)
    const mid = tintSky(ch.skyMid, baseLum * 0.86, baseLum * 0.92, baseLum * 0.98)
    const hor = tintSky(ch.skyHorizon, baseLum * 0.95, baseLum * 1.0, baseLum * 1.04)

    const g = ctx.createLinearGradient(0, 0, 0, h)
    g.addColorStop(0, rgbCss(top))
    g.addColorStop(0.52, rgbCss(mid))
    g.addColorStop(0.82, rgbCss(hor))
    g.addColorStop(1, rgbCss(mid))
    ctx.fillStyle = g
    ctx.fillRect(0, 0, w, h)

    // 太阳 / 月亮柔和光晕圆盘（晴天与轻云时可见，受 sunElevation 与 sunAzimuth 驱动）
    if (dim > 0.25 && overcast < 0.78) {
      const clearVis = (1 - overcast * 1.15) * dim
      if (ch.sun > 0.08 && ch.sunElevation > -0.05) {
        const sunX = (((ch.sunAzimuth / (Math.PI * 2)) % 1) + 1.25) % 1 * w
        const sunY = h * Math.max(0.14, Math.min(0.76, 0.78 - ch.sunElevation * 0.62))
        const r = h * (0.11 + (1 - Math.min(1, ch.sunElevation)) * 0.08)
        const sg = ctx.createRadialGradient(sunX, sunY, 1, sunX, sunY, r)
        sg.addColorStop(0, rgbCss([1, Math.min(1, ch.sunColor[1] + 0.12), Math.min(1, ch.sunColor[2] + 0.1)], 0.92 * clearVis))
        sg.addColorStop(0.35, rgbCss(ch.sunColor, 0.48 * clearVis))
        sg.addColorStop(1, rgbCss(ch.sunColor, 0))
        ctx.fillStyle = sg
        ctx.fillRect(sunX - r, sunY - r, r * 2, r * 2)
      } else if (ch.stars > 0.3) {
        const moonX = w * 0.72
        const moonY = h * 0.28
        const r = h * 0.09
        const mg = ctx.createRadialGradient(moonX, moonY, 1, moonX, moonY, r)
        mg.addColorStop(0, `rgba(235, 245, 255, ${(0.9 * ch.stars * clearVis).toFixed(2)})`)
        mg.addColorStop(0.32, `rgba(180, 210, 245, ${(0.35 * ch.stars * clearVis).toFixed(2)})`)
        mg.addColorStop(1, 'rgba(180, 210, 245, 0)')
        ctx.fillStyle = mg
        ctx.fillRect(moonX - r, moonY - r, r * 2, r * 2)
      }
    }

    // 柔和层云/晚霞流云（多云/小雨时云量与厚度增加）
    if (dim > 0.15) {
      const cloudAlpha = Math.max(
        0.06,
        Math.min(0.62, (1 - ch.stars * 0.82) * (0.32 + this.cloudAmount * 0.3)),
      )
      const cloudCol: RgbTuple = [
        Math.min(1, hor[0] * 1.1 + 0.06 * dim),
        Math.min(1, hor[1] * 1.06 + 0.06 * dim),
        Math.min(1, hor[2] * 1.05 + 0.06 * dim),
      ]
      ctx.fillStyle = rgbCss(cloudCol, cloudAlpha)
      const cloudCount = 14 + Math.round(this.cloudAmount * 14)
      for (let i = 0; i < cloudCount; i++) {
        const cx = ((i * 29) % w) - 10
        const cy = h * (0.28 + (i % 6) * 0.082)
        const cw = 22 + (i % 4) * 14 + this.cloudAmount * 16
        const ch2 = 3 + (i % 3) * 2.2 + this.cloudAmount * 2
        ctx.fillRect(cx, cy, cw, ch2)
      }
    }

    // 夜晚星点（多云/下雨时自动淡出）
    const starVis = ch.stars * (1 - overcast * 0.9)
    if (starVis > 0.08 && tunnelAmt < 0.4) {
      ctx.fillStyle = `rgba(240, 246, 255, ${(starVis * 0.82 * dim).toFixed(2)})`
      for (let s = 0; s < 36; s++) {
        const sx = (s * 37 + 11) % w
        const sy = (s * 19 + 5) % Math.round(h * 0.5)
        ctx.fillRect(sx, sy, 1.3, 1.3)
      }
    }

    this.skyTex.needsUpdate = true
  }

  update(dt: number, ch: DayNightChannels, focusZ = 0): void {
    this.stationChimePulse = false
    this.departHornPulse = false

    // ---- 0. 天气平滑过渡（晴 / 多云 / 小雨）----
    const targetRain = this.weatherMode === 'rain' ? 1 : 0
    const targetCloud = this.weatherMode === 'clear' ? 0 : this.weatherMode === 'cloudy' ? 0.72 : 1
    this.rainAmount = approach(this.rainAmount, targetRain, 0.85, dt)
    this.cloudAmount = approach(this.cloudAmount, targetCloud, 0.85, dt)

    // ---- 1. 旅程速度与进出站状态机（350 km/h 巡航 ⇄ 站台停靠）----
    switch (this.journeyPhase) {
      case 'cruising':
        this.speedKmh = approach(this.speedKmh, CRUISE_KMH, 42, dt)
        this.journeyTimer -= dt
        if (this.journeyTimer <= 0 && this.tunnel.phase === 'idle') {
          this.triggerStationStop()
        }
        break
      case 'approaching': {
        // 按剩余距离平滑制动到站台中心（stationZ → 0）
        const dist = Math.max(0, this.stationZ)
        const targetKmh = Math.max(12, Math.min(CRUISE_KMH, Math.sqrt(dist * 2.3) * 13.5))
        this.speedKmh = approach(this.speedKmh, dist < 1.2 ? 0 : targetKmh, 85, dt)
        const stepM = this.speedKmh * KMH_TO_MS * dt
        this.stationZ -= stepM
        if (this.stationZ <= 0.4 || this.speedKmh <= 1) {
          this.stationZ = 0
          this.speedKmh = 0
          this.journeyPhase = 'stopped'
          this.journeyTimer = 7.5 // 停站 7.5 秒供乘客欣赏站台
          this.stationIdx = (this.stationIdx + 1) % STATIONS.length
          this.stationChimePulse = true
          // 自动旅程模式下，每站出站后自动衔接下一段地貌
          if (this.biomeMode === 'auto') {
            this.currentBiome = BIOME_ORDER[this.stationIdx % BIOME_ORDER.length] ?? 'waterTown'
            this.biomeTimer = 38
          }
        }
        break
      }
      case 'stopped':
        this.speedKmh = 0
        this.journeyTimer -= dt
        if (this.journeyTimer <= 0) {
          this.journeyPhase = 'departing'
          this.stationChimePulse = true
          this.departHornPulse = true
        }
        break
      case 'departing':
        this.speedKmh = approach(this.speedKmh, CRUISE_KMH, 44, dt)
        this.stationZ -= this.speedKmh * KMH_TO_MS * dt
        if (this.stationZ < -260 && this.speedKmh >= CRUISE_KMH - 2) {
          this.journeyPhase = 'cruising'
          this.legDurationSec = 92 + Math.random() * 25
          this.journeyTimer = this.legDurationSec
        }
        break
    }

    const speedMs = this.speedKmh * KMH_TO_MS
    this.scroll += speedMs * dt

    // 站台可见性与滑动定位
    const showStation =
      this.journeyPhase !== 'cruising' || (this.stationZ > -260 && this.stationZ < 350)
    this.stationGroup.visible = showStation && this.stationZ > -255 && this.stationZ < 345
    if (this.stationGroup.visible) {
      this.stationGroup.position.z = this.stationZ
    }

    // ---- 2. 五大地貌导演轮换与平滑权重插值 ----
    if (this.biomeMode === 'auto' && this.journeyPhase === 'cruising' && this.tunnel.phase === 'idle') {
      this.biomeTimer -= dt
      if (this.biomeTimer <= 0) {
        this.biomeTimer = 32 + Math.random() * 12
        const curIdx = BIOME_ORDER.indexOf(this.currentBiome)
        this.currentBiome = BIOME_ORDER[(curIdx + 1) % BIOME_ORDER.length] ?? 'waterTown'
        // 切入翠微丘陵地貌后不久安排一次穿山隧道体验
        if (this.currentBiome === 'hillsTunnel' && this.tunnel.timer > 10) {
          this.tunnel.timer = 7
        }
      }
    }

    const b = this.currentBiome
    const fadeRate = 0.45
    this.wWater = approach(this.wWater, b === 'waterTown' ? 0.36 : b === 'riverBridge' ? 0.96 : 0, fadeRate, dt)
    this.wBridge = approach(this.wBridge, b === 'riverBridge' ? 1 : 0, fadeRate * 1.3, dt)
    const targetHills =
      b === 'hillsTunnel' ? 1.0 : b === 'waterTown' ? 0.54 : b === 'windPlains' ? 0.28 : b === 'riverBridge' ? 0.22 : 0.18
    this.wHills = approach(this.wHills, targetHills, fadeRate, dt)
    this.wWind = approach(this.wWind, b === 'windPlains' ? 1 : 0, fadeRate, dt)
    this.wCity = approach(this.wCity, b === 'metroCity' || this.stationGroup.visible ? 1 : 0, fadeRate, dt)

    // ---- 3. 隧道状态机（带实体混凝土隧道洞门迎面扑入动画）----
    const T = this.tunnel
    switch (T.phase) {
      case 'idle':
        if (this.journeyPhase === 'cruising' && this.speedKmh > 200) {
          T.timer -= dt
          if (T.timer <= 0) {
            T.phase = 'entering'
            this.portalZ = 165
          }
        }
        break
      case 'entering':
        this.portalZ -= speedMs * dt
        T.amount = Math.min(1, T.amount + dt / 1.25)
        if (T.amount >= 1) {
          T.phase = 'inside'
          T.timer = 5.5 + Math.random() * 4.5
        }
        break
      case 'inside':
        T.timer -= dt
        if (T.timer <= 0) {
          T.phase = 'exiting'
          this.portalZ = 95
        }
        break
      case 'exiting':
        this.portalZ -= speedMs * dt
        T.amount = Math.max(0, T.amount - dt / 1.25)
        if (T.amount <= 0) {
          T.phase = 'idle'
          T.timer = 65 + Math.random() * 45
        }
        break
    }
    this.tubeMesh.visible = T.amount > 0.01
    this.tunnelMat.opacity = T.amount
    this.portalMesh.visible = (T.phase === 'entering' || T.phase === 'exiting') && this.portalZ > -25
    if (this.portalMesh.visible) this.portalMesh.position.z = this.portalZ

    // ---- 4. 邻线 700km/h 对向高铁呼啸会车 ----
    this.passingTrainPulse = Math.max(0, this.passingTrainPulse - dt * 2.6)
    if (!this.meetActive) {
      if (this.journeyPhase === 'cruising' && T.phase === 'idle' && this.speedKmh > 240) {
        this.meetTimer -= dt
        if (this.meetTimer <= 0) {
          this.meetActive = true
          this.meetZ = 240
        }
      }
    } else {
      const relSpeedMs = speedMs + 97.2 // 对向同样 350km/h → 相对 ~194.4 m/s
      const prevZ = this.meetZ
      this.meetZ -= relSpeedMs * dt
      if ((prevZ > 24 && this.meetZ <= 24) || Math.abs(this.meetZ) < 28) {
        this.passingTrainPulse = 1
      }
      if (this.meetZ < -240) {
        this.meetActive = false
        this.meetTimer = 42 + Math.random() * 32
      }
    }
    this.passingTrainGroup.visible = this.meetActive
    if (this.meetActive) {
      this.passingTrainGroup.position.z = this.meetZ
      const winGlow = ch.townLights > 0.3 ? 1.0 : 0.25
      this.passingWinMat.color.setRGB(winGlow, winGlow * 0.9, winGlow * 0.72)
    }

    // ---- 5. 24h 天空、天气氛围色调与昼夜/隧道亮度合成 ----
    this.updateSkyCanvas(ch, T.amount)
    const weatherDim = 1 - this.cloudAmount * 0.18 - this.rainAmount * 0.14
    const bright = Math.max(0.03, ch.windowWorld * weatherDim * (1 - T.amount * 0.95))
    const coolR = 1 - this.rainAmount * 0.12
    const coolG = 1 - this.rainAmount * 0.06
    const coolB = 1 + this.rainAmount * 0.08
    const ar = bright * ch.atmosphereTint[0] * coolR
    const ag = bright * ch.atmosphereTint[1] * coolG
    const ab = bright * ch.atmosphereTint[2] * coolB

    this.terrainMat.color.setRGB(ar, ag, ab)
    this.trackMat.color.setRGB(ar, ag, ab)
    this.mountainMat.color.setRGB(
      Math.min(1.2, ar * 0.92 + ch.skyHorizon[0] * 0.24 * (1 - T.amount)),
      Math.min(1.2, ag * 0.92 + ch.skyHorizon[1] * 0.24 * (1 - T.amount)),
      Math.min(1.2, ab * 0.96 + ch.skyHorizon[2] * 0.24 * (1 - T.amount)),
    )

    // 江河水面 + 日落/夜晚波光反射带
    this.waterMesh.visible = this.wWater > 0.02
    if (this.waterMesh.visible) {
      this.waterMat.opacity = this.wWater
      this.waterMat.color.setRGB(
        Math.min(1.25, ar * 0.7 + ch.skyHorizon[0] * 0.55 * (1 - T.amount)),
        Math.min(1.25, ag * 0.78 + ch.skyHorizon[1] * 0.45 * (1 - T.amount)),
        Math.min(1.25, ab * 0.88 + ch.skyHorizon[2] * 0.4 * (1 - T.amount)),
      )
    }
    const lowSunGlint = ch.sun > 0.12 && ch.sunElevation < 0.35 ? 1 - ch.sunElevation / 0.35 : 0
    const moonGlint = ch.stars > 0.3 ? ch.stars * 0.45 : 0
    const shimmerOp =
      this.wWater * Math.max(lowSunGlint * 0.42, moonGlint * 0.3) * (1 - this.cloudAmount * 0.85) * (1 - T.amount)
    this.waterShimmerMesh.visible = shimmerOp > 0.02
    if (this.waterShimmerMesh.visible) {
      this.waterShimmerMat.opacity = shimmerOp
      if (lowSunGlint >= moonGlint) {
        this.waterShimmerMat.color.setRGB(ch.sunColor[0], ch.sunColor[1] * 0.9, ch.sunColor[2] * 0.7)
      } else {
        this.waterShimmerMat.color.setRGB(0.68, 0.8, 1.0)
      }
      this.waterShimmerMesh.position.z = Math.sin(ch.sunAzimuth) * 42
    }

    // 立体双层群山随地貌权重平滑升降，并按 340m 周期连续向后视差滚动（无接缝、无尽延伸）
    if (this.layers >= 2) {
      this.hillsMesh.visible = this.wHills > 0.03 && T.amount < 0.95
      this.hillsMesh.scale.y = Math.max(0.08, this.wHills)
      this.hillsMesh.position.y = -3.8 * (1 - this.wHills)
      this.hillsMesh.position.z = wrap(-this.scroll * 0.46, HILL_PERIOD) - HILL_PERIOD * 0.5
    }

    // 夜晚万家灯火（现代都市地貌时密度与亮度增强）
    const cityBoost = 0.55 + this.wCity * 0.45
    this.townMat.opacity = ch.townLights * cityBoost * (1 - T.amount) * (1 - this.wBridge * 0.65)
    this.townMesh.visible = this.townMat.opacity > 0.015

    this.poleMesh.visible = T.amount < 0.92

    // ---- 6. 多层视差纹理滚动 + 3D 立体混凝土枕木分段滚动 ----
    if (this.trackMat.map) this.trackMat.map.offset.y = -(this.scroll / 560) * 64
    if (this.terrainMat.map) this.terrainMat.map.offset.y = (this.scroll / 960) * 2
    if (this.waterMat.map) {
      this.waterMat.map.offset.y = (this.scroll / 960) * 3
      this.waterMat.map.offset.x = (performance.now() * 0.00004) % 1
    }
    if (this.mountainMat.map) this.mountainMat.map.offset.x = (this.scroll * 0.000085) % 1
    if (this.townMat.map) this.townMat.map.offset.x = (this.scroll * 0.00022) % 1
    if (this.tunnelMat.map) this.tunnelMat.map.offset.x = -(this.scroll / 210) * 9

    const slCount = this.sleeperMesh.count
    this.sleeperMesh.visible = slCount > 0
    if (slCount > 0) {
      const chunkLen = 5.0
      const slSpan = slCount * chunkLen
      // 按 5.0m 周期整倍数锚定在玩家所在车厢及车头前方视野，跨车厢走动零跳变且司机室前窗享有 45m+ 3D 立体轨枕纵深
      const baseZ = Math.floor((focusZ - 18) / chunkLen) * chunkLen
      this.quatTmp.identity()
      for (let k = 0; k < slCount; k++) {
        const z = baseZ + wrap(k * chunkLen - this.scroll - baseZ, slSpan)
        this.mTmp.compose(this.posTmp.set(0, 0, z), this.quatTmp, this.scaleOne)
        this.sleeperMesh.setMatrixAt(k, this.mTmp)
      }
      this.sleeperMesh.instanceMatrix.needsUpdate = true
    }

    // ---- 7. 接触网电杆 & 高架桥墩循环滚动 ----
    let idx = 0
    for (const side of [-1, 1] as const) {
      const poleX = side === 1 ? 2.95 : -6.48
      this.quatTmp.setFromAxisAngle(AXIS_Y, side === 1 ? 0 : Math.PI)
      for (let k = 0; k < POLE_PER_SIDE; k++) {
        const z = wrap(k * POLE_SPACING - this.scroll, POLE_SPAN) - POLE_SPAN / 2
        this.mTmp.compose(this.posTmp.set(poleX, -1.1, z), this.quatTmp, this.scaleOne)
        this.poleMesh.setMatrixAt(idx++, this.mTmp)
      }
    }
    this.poleMesh.instanceMatrix.needsUpdate = true

    idx = 0
    this.quatTmp.identity()
    for (const side of [-1, 1] as const) {
      const pierX = side === 1 ? 1.2 : -4.9
      for (let k = 0; k < PIER_PER_SIDE; k++) {
        const z = wrap(k * PIER_SPACING - this.scroll, PIER_SPAN) - PIER_SPAN / 2
        this.mTmp.compose(this.posTmp.set(pierX, 0, z), this.quatTmp, this.scaleOne)
        this.pierMesh.setMatrixAt(idx++, this.mTmp)
      }
    }
    this.pierMesh.instanceMatrix.needsUpdate = true

    // ---- 8. 跨江特大桥斜拉索主塔（riverBridge）----
    this.bridgeMesh.visible = this.wBridge > 0.04 && T.amount < 0.92
    if (this.bridgeMesh.visible) {
      const bridgeSpan = 360
      let bi = 0
      for (const side of [-1, 1] as const) {
        const bx = side === 1 ? 3.5 : -7.3
        for (let k = 0; k < 3; k++) {
          const z = wrap(k * 120 - this.scroll, bridgeSpan) - bridgeSpan / 2
          this.mTmp.compose(
            this.posTmp.set(bx, -1.5 - (1 - this.wBridge) * 28, z),
            this.quatTmp,
            this.scaleTmp.set(1, Math.max(0.1, this.wBridge), 1),
          )
          this.bridgeMesh.setMatrixAt(bi++, this.mTmp)
        }
      }
      this.bridgeMesh.instanceMatrix.needsUpdate = true
    }

    // ---- 9. 城市低矮通透护栏（metroCity 巡航段激活，顶高远低于窗台绝不挡景）----
    const barrierVis = this.wCity * (this.stationGroup.visible ? 0 : 1)
    this.barrierMesh.visible = barrierVis > 0.08 && T.amount < 0.9
    if (this.barrierMesh.visible) {
      const bSpan = 160
      for (let k = 0; k < 14; k++) {
        const z = wrap(k * 3.9 - this.scroll, bSpan) - bSpan / 2
        this.quatTmp.identity()
        this.mTmp.compose(
          this.posTmp.set(2.74, -0.54, z),
          this.quatTmp,
          this.scaleTmp.set(1, barrierVis, 1),
        )
        this.barrierMesh.setMatrixAt(k * 2, this.mTmp)
        this.quatTmp.setFromAxisAngle(AXIS_Y, Math.PI)
        this.mTmp.compose(
          this.posTmp.set(-6.34, -0.54, z),
          this.quatTmp,
          this.scaleTmp.set(1, barrierVis, 1),
        )
        this.barrierMesh.setMatrixAt(k * 2 + 1, this.mTmp)
      }
      this.barrierMesh.instanceMatrix.needsUpdate = true
    }

    // 低档（layers === 1）跳过中景 3D 散景矩阵刷新，进一步节省低端机 CPU
    if (this.layers < 2) {
      this.windTowerMesh.visible = false
      this.windRotorMesh.visible = false
      this.pylonTowerMesh.visible = false
      this.overpassMesh.visible = false
      this.overpassLightsMesh.visible = false
      return
    }

    // ---- 10. 3D 建筑/江南民居/白色蔬菜大棚/江轮对象池（按槽位绕回无缝过渡，彻底消除瞬切！）----
    const propScroll = this.scroll * 0.88
    const activeBldgs = this.buildingMesh.count
    this.buildingMesh.visible = T.amount < 0.92 && activeBldgs > 0
    if (this.buildingMesh.visible) {
      let colorChanged = this.propColorsDirty
      for (let i = 0; i < activeBldgs; i++) {
        const slot = this.propSlots[i]!
        if (advanceSlotBiome(slot, propScroll, PROP_SPAN, b)) {
          colorChanged = true
        }
        const sb = slot.slotBiome
        const z = wrap(slot.zBase - propScroll, PROP_SPAN) - PROP_SPAN / 2
        const x = slot.side * (slot.distX + (slot.side === -1 ? 4 : 0))
        this.quatTmp.setFromAxisAngle(AXIS_Y, (slot.seed % 4) * 0.4)

        if (sb === 'metroCity') {
          const h = 18 + (slot.seed % 6) * 11
          const w = 7 + (slot.seed % 3) * 3.5
          this.mTmp.compose(this.posTmp.set(x, -5.8, z), this.quatTmp, this.scaleTmp.set(w, h, w))
          if (colorChanged) {
            this.buildingMesh.setColorAt(i, this.tmpColor.setHex(slot.seed % 2 === 0 ? 0x5d728a : 0x7c8694))
          }
        } else if (sb === 'riverBridge') {
          const activeShip = slot.seed % 5 === 0 ? 1 : 0.001
          this.quatTmp.identity()
          this.mTmp.compose(
            this.posTmp.set(x * 1.15, -5.3, z),
            this.quatTmp,
            this.scaleTmp.set(4.2 * activeShip, 2.2 * activeShip, 18 * activeShip),
          )
          if (colorChanged) this.buildingMesh.setColorAt(i, this.tmpColor.setHex(0x37495c))
        } else if (sb === 'hillsTunnel') {
          // 丘陵山区：稀疏农舍
          const activeHut = slot.seed % 4 === 0 ? 1 : 0.001
          this.mTmp.compose(
            this.posTmp.set(x, -5.8, z),
            this.quatTmp,
            this.scaleTmp.set(4.2 * activeHut, 3.2 * activeHut, 5.2 * activeHut),
          )
          if (colorChanged) this.buildingMesh.setColorAt(i, this.tmpColor.setHex(0xd6d2c8))
        } else if (sb === 'windPlains' || (sb === 'waterTown' && slot.seed % 4 === 1)) {
          // 白色蔬菜大棚群（中国高铁沿线极具辨识度的农田景观）
          const showShed = sb === 'waterTown' || slot.seed % 3 === 0 ? 1 : 0.001
          this.quatTmp.identity()
          this.mTmp.compose(
            this.posTmp.set(x, -5.8, z),
            this.quatTmp,
            this.scaleTmp.set(5.4 * showShed, 1.9 * showShed, 16.5 * showShed),
          )
          if (colorChanged) this.buildingMesh.setColorAt(i, this.tmpColor.setHex(0xeef2f5))
        } else {
          // 江南水乡：白墙黛瓦坡屋顶民居群落
          const w = 4.6 + (slot.seed % 3) * 1.6
          const h = 3.8 + (slot.seed % 2) * 1.8
          this.mTmp.compose(this.posTmp.set(x, -5.8, z), this.quatTmp, this.scaleTmp.set(w, h, w * 1.25))
          if (colorChanged) {
            this.buildingMesh.setColorAt(i, this.tmpColor.setHex(slot.seed % 3 === 0 ? 0xd8d6cf : 0xe6e3da))
          }
        }
        this.buildingMesh.setMatrixAt(i, this.mTmp)
      }
      this.buildingMesh.instanceMatrix.needsUpdate = true
      if (colorChanged && this.buildingMesh.instanceColor) {
        this.buildingMesh.instanceColor.needsUpdate = true
        this.propColorsDirty = false
      }
    }

    // ---- 11. 3D 林木群落（同样按槽位绕回无缝过渡）----
    const treeScroll = this.scroll * 0.92
    const activeTrees = this.treeMesh.count
    this.treeMesh.visible = T.amount < 0.92 && activeTrees > 0
    if (this.treeMesh.visible) {
      this.quatTmp.identity()
      for (let i = 0; i < activeTrees; i++) {
        const slot = this.treeSlots[i]!
        advanceSlotBiome(slot, treeScroll, PROP_SPAN, b)
        const sb = slot.slotBiome
        const ts = sb === 'riverBridge' ? 0.001 : sb === 'hillsTunnel' ? 1.35 : sb === 'waterTown' ? 1.0 : 0.55
        const z = wrap(slot.zBase - treeScroll, PROP_SPAN) - PROP_SPAN / 2
        const x = slot.side * (slot.distX + (slot.side === -1 ? 4 : 0))
        const s = (0.85 + (slot.seed % 4) * 0.25) * ts
        this.mTmp.compose(this.posTmp.set(x, -5.8, z), this.quatTmp, this.scaleTmp.set(s, s, s))
        this.treeMesh.setMatrixAt(i, this.mTmp)
      }
      this.treeMesh.instanceMatrix.needsUpdate = true
    }

    // ---- 12. 北方旷野白色风力发电机矩阵（三叶风轮实时匀速旋转）----
    const showWind = this.wWind > 0.04 && T.amount < 0.92 && this.windTowerMesh.count > 0
    this.windTowerMesh.visible = showWind
    this.windRotorMesh.visible = showWind
    if (showWind) {
      this.rotorAngle = (this.rotorAngle + dt * 1.85) % (Math.PI * 2)
      const activeWind = this.windTowerMesh.count
      for (let i = 0; i < activeWind; i++) {
        const slot = this.windSlots[i]!
        const z = wrap(slot.zBase - this.scroll * 0.85, PROP_SPAN) - PROP_SPAN / 2
        const x = slot.side * (slot.distX + 10)
        const s = this.wWind * (0.85 + (slot.seed % 3) * 0.15)
        this.quatTmp.setFromAxisAngle(AXIS_Y, slot.side === 1 ? -Math.PI * 0.38 : Math.PI * 0.38)
        this.mTmp.compose(this.posTmp.set(x, -5.8, z), this.quatTmp, this.scaleTmp.set(s, s, s))
        this.windTowerMesh.setMatrixAt(i, this.mTmp)

        this.quatRotor.setFromAxisAngle(AXIS_Z, this.rotorAngle + slot.seed * 0.7)
        this.mRotor.compose(this.posTmp.set(0, 34.4, 1.65), this.quatRotor, this.scaleOne)
        this.mRotor.premultiply(this.mTmp)
        this.windRotorMesh.setMatrixAt(i, this.mRotor)
      }
      this.windTowerMesh.instanceMatrix.needsUpdate = true
      this.windRotorMesh.instanceMatrix.needsUpdate = true
    }

    // ---- 13. 远景高压输电铁塔 & 跨线公路立交桥（含夜间红白车灯流）----
    const showPylons = T.amount < 0.92 && this.wBridge < 0.6 && this.pylonTowerMesh.count > 0
    this.pylonTowerMesh.visible = showPylons
    if (showPylons) {
      this.quatTmp.identity()
      const activePylons = this.pylonTowerMesh.count
      for (let i = 0; i < activePylons; i++) {
        const slot = this.pylonSlots[i]!
        const z = wrap(slot.zBase - this.scroll * 0.82, PROP_SPAN) - PROP_SPAN / 2
        const x = slot.side * slot.distX
        this.mTmp.compose(this.posTmp.set(x, -5.8, z), this.quatTmp, this.scaleOne)
        this.pylonTowerMesh.setMatrixAt(i, this.mTmp)
      }
      this.pylonTowerMesh.instanceMatrix.needsUpdate = true
    }

    const showOverpass = T.amount < 0.9 && !this.stationGroup.visible && this.wBridge < 0.5 && this.wHills < 0.65
    this.overpassMesh.visible = showOverpass
    const nightTrafficOp = showOverpass ? ch.townLights * 0.88 * (1 - T.amount) : 0
    this.overpassLightsMesh.visible = nightTrafficOp > 0.04
    if (showOverpass) {
      this.quatTmp.identity()
      const ovSpan = 420
      for (let k = 0; k < 2; k++) {
        const z = wrap(k * 210 + 65 - this.scroll, ovSpan) - ovSpan / 2
        this.mTmp.compose(this.posTmp.set(0, 0, z), this.quatTmp, this.scaleOne)
        this.overpassMesh.setMatrixAt(k, this.mTmp)
        if (this.overpassLightsMesh.visible) {
          this.overpassLightsMesh.setMatrixAt(k, this.mTmp)
        }
      }
      this.overpassMesh.instanceMatrix.needsUpdate = true
      if (this.overpassLightsMesh.visible) {
        this.overpassLightsMat.opacity = nightTrafficOp
        if (this.overpassLightsMat.map) {
          this.overpassLightsMat.map.offset.x = (performance.now() * 0.00025) % 1
        }
        this.overpassLightsMesh.instanceMatrix.needsUpdate = true
      }
    }
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose()
  }
}
