/**
 * 24 小时连续天光与昼夜控制器：
 * - 完整保留原有 DayNightController toggle()/blend/DAY_CHANNELS/NIGHT_CHANNELS 契约（<1s 快速昼夜切换）
 * - 新增 24h 连续时间流逝（autoCycle）：清晨朝霞 → 晴朗正午 → 金色夕阳斜射 → 蓝调暮色 → 繁星城市夜景
 * - 输出太阳仰角、太阳色温、三段天空渐变色、远景大气雾色与室内 PMREM 环境光倍率（主循环零对象分配）
 */

export type TimeOfDay = 'day' | 'night'
export type TimePreset = 'dawn' | 'day' | 'sunset' | 'dusk' | 'night'

export type RgbTuple = [number, number, number]

/** 各光照/大气视觉通道取值。 */
export interface DayNightChannels {
  /** 环境半球光 */
  ambient: number
  /** 窗外太阳方向光强度 */
  sun: number
  /** 车顶灯带 emissive 强度 */
  strips: number
  /** 室内点光 */
  cabinPoint: number
  /** LED 信息屏 emissive */
  screen: number
  /** 窗外景（地表/山脉/电杆）基础亮度倍率 */
  windowWorld: number
  /** 夜间城镇灯光透明度 */
  townLights: number
  /** 窗玻璃内反射层透明度 */
  glassReflect: number
  /** 当前 24 小时制时刻 0..24 */
  hour: number
  /** 太阳仰角（弧度）：日出/日落低仰角金光斜射进客室 */
  sunElevation: number
  /** 太阳方位偏角（弧度） */
  sunAzimuth: number
  /** 太阳光 RGB 颜色 (0..1) */
  sunColor: RgbTuple
  /** 天顶颜色 */
  skyTop: RgbTuple
  /** 天空中段颜色 */
  skyMid: RgbTuple
  /** 地平线霞光颜色 */
  skyHorizon: RgbTuple
  /** 远景山脉/地表大气色调乘数 */
  atmosphereTint: RgbTuple
  /** 星空可见度 0..1 */
  stars: number
  /** 车内 PMREM 环境反射贴图强度 */
  envIntensity: number
}

export const DAY_CHANNELS: DayNightChannels = {
  ambient: 0.85,
  sun: 1.1,
  strips: 0.55,
  cabinPoint: 0.35,
  screen: 0.8,
  windowWorld: 1,
  townLights: 0,
  glassReflect: 0.05,
  hour: 10.5,
  sunElevation: 0.84,
  sunAzimuth: 0.35,
  sunColor: [1.0, 0.96, 0.88],
  skyTop: [0.24, 0.5, 0.82],
  skyMid: [0.56, 0.76, 0.94],
  skyHorizon: [0.87, 0.93, 0.97],
  atmosphereTint: [1.0, 1.0, 1.0],
  stars: 0,
  envIntensity: 1.0,
}

export const NIGHT_CHANNELS: DayNightChannels = {
  ambient: 0.3,
  sun: 0,
  strips: 1.7,
  cabinPoint: 0.9,
  screen: 1.6,
  windowWorld: 0.12,
  townLights: 1,
  glassReflect: 0.45,
  hour: 22.5,
  sunElevation: -0.35,
  sunAzimuth: -0.6,
  sunColor: [0.35, 0.45, 0.68],
  skyTop: [0.02, 0.03, 0.08],
  skyMid: [0.04, 0.07, 0.14],
  skyHorizon: [0.09, 0.12, 0.22],
  atmosphereTint: [0.55, 0.65, 0.88],
  stars: 1,
  envIntensity: 0.52,
}

export const PRESET_HOURS: Record<TimePreset, number> = {
  dawn: 6.35, // 清晨朝霞 06:21
  day: 10.5, // 晴朗白昼 10:30
  sunset: 17.65, // 金色夕阳 17:39
  dusk: 19.15, // 蓝调暮色 19:09
  night: 22.5, // 静谧深夜 22:30
}

interface Keyframe extends Omit<DayNightChannels, 'hour'> {
  hour: number
}

const KEYFRAMES: readonly Keyframe[] = [
  {
    // 00:00 午夜
    ...NIGHT_CHANNELS,
    hour: 0,
  },
  {
    // 05:10 破晓前微光
    ...NIGHT_CHANNELS,
    hour: 5.15,
    skyTop: [0.05, 0.08, 0.18],
    skyMid: [0.12, 0.16, 0.3],
    skyHorizon: [0.28, 0.24, 0.36],
    stars: 0.65,
    townLights: 0.85,
    windowWorld: 0.2,
  },
  {
    // 06:21 清晨粉金朝霞
    hour: 6.35,
    ambient: 0.62,
    sun: 0.82,
    strips: 0.95,
    cabinPoint: 0.55,
    screen: 1.05,
    windowWorld: 0.72,
    townLights: 0.22,
    glassReflect: 0.14,
    sunElevation: 0.16,
    sunAzimuth: 0.75,
    sunColor: [1.0, 0.72, 0.52],
    skyTop: [0.22, 0.36, 0.64],
    skyMid: [0.58, 0.62, 0.78],
    skyHorizon: [0.98, 0.74, 0.58],
    atmosphereTint: [1.04, 0.9, 0.86],
    stars: 0.05,
    envIntensity: 0.82,
  },
  {
    // 10:30 晴朗白昼（严格等于 DAY_CHANNELS）
    ...DAY_CHANNELS,
    hour: 10.5,
  },
  {
    // 15:00 午后暖阳
    ...DAY_CHANNELS,
    hour: 15.0,
    sunElevation: 0.68,
    sunAzimuth: -0.15,
    sunColor: [1.0, 0.94, 0.83],
  },
  {
    // 17:39 金色落日斜阳（低角度金橙阳光射入车厢）
    hour: 17.65,
    ambient: 0.66,
    sun: 1.18,
    strips: 0.92,
    cabinPoint: 0.52,
    screen: 1.05,
    windowWorld: 0.82,
    townLights: 0.18,
    glassReflect: 0.14,
    sunElevation: 0.14,
    sunAzimuth: -0.58,
    sunColor: [1.0, 0.56, 0.24],
    skyTop: [0.18, 0.29, 0.56],
    skyMid: [0.68, 0.46, 0.46],
    skyHorizon: [1.0, 0.6, 0.28],
    atmosphereTint: [1.1, 0.82, 0.64],
    stars: 0,
    envIntensity: 0.88,
  },
  {
    // 19:09 蓝调暮色（天际余晖 + 华灯初上）
    hour: 19.15,
    ambient: 0.42,
    sun: 0.16,
    strips: 1.48,
    cabinPoint: 0.78,
    screen: 1.42,
    windowWorld: 0.34,
    townLights: 0.82,
    glassReflect: 0.34,
    sunElevation: 0.02,
    sunAzimuth: -0.75,
    sunColor: [0.85, 0.44, 0.35],
    skyTop: [0.06, 0.1, 0.26],
    skyMid: [0.15, 0.22, 0.44],
    skyHorizon: [0.56, 0.34, 0.36],
    atmosphereTint: [0.72, 0.74, 0.95],
    stars: 0.45,
    envIntensity: 0.64,
  },
  {
    // 22:30 静谧深夜（严格等于 NIGHT_CHANNELS）
    ...NIGHT_CHANNELS,
    hour: 22.5,
  },
  {
    // 24:00 闭合回午夜
    ...NIGHT_CHANNELS,
    hour: 24.0,
  },
]

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function lerpRgb(out: RgbTuple, a: RgbTuple, b: RgbTuple, t: number): void {
  out[0] = lerp(a[0], b[0], t)
  out[1] = lerp(a[1], b[1], t)
  out[2] = lerp(a[2], b[2], t)
}

function cloneChannels(src: DayNightChannels): DayNightChannels {
  return {
    ...src,
    sunColor: [...src.sunColor],
    skyTop: [...src.skyTop],
    skyMid: [...src.skyMid],
    skyHorizon: [...src.skyHorizon],
    atmosphereTint: [...src.atmosphereTint],
  }
}

export class DayNightController {
  mode: TimeOfDay = 'day'
  /** 0 = 白天，1 = 夜晚（快速切换与夜间程度读数） */
  blend = 0
  transitioning = false
  /** 24 小时制连续时钟（默认 10:30 白天） */
  hour = DAY_CHANNELS.hour
  /** 是否开启随时间自动连续流逝（现实 cycleDurationSec 秒走完 24 小时） */
  autoCycle = false
  cycleDurationSec = 210

  /** true = 正在执行 toggle() 二值快速切换；false = 使用 24h 连续关键帧曲线 */
  private useBinaryBlend = true
  private presetTransition: { fromHour: number; toHour: number; elapsed: number } | null = null
  private sampled: DayNightChannels = cloneChannels(DAY_CHANNELS)

  constructor(public durationSec = 0.8) {}

  /** 快速切换白天 ⇄ 夜晚（保持 <1s 生效契约与单调插值）。 */
  toggle(): void {
    this.presetTransition = null
    this.useBinaryBlend = true
    this.mode = this.mode === 'day' ? 'night' : 'day'
    this.transitioning = true
  }

  set(mode: TimeOfDay): void {
    if (this.mode !== mode) this.toggle()
  }

  /** 平滑跳转到指定时段预设（清晨 / 白昼 / 夕阳 / 暮色 / 夜晚）。 */
  setPreset(preset: TimePreset): void {
    const targetHour = PRESET_HOURS[preset]
    this.useBinaryBlend = false
    this.presetTransition = { fromHour: this.hour, toHour: targetHour, elapsed: 0 }
    this.transitioning = true
    this.mode = preset === 'night' || preset === 'dusk' ? 'night' : 'day'
  }

  /** 直接设定时刻（0..24），供测试或精细控制。 */
  setHour(h: number): void {
    this.hour = ((h % 24) + 24) % 24
    this.useBinaryBlend = false
    this.presetTransition = null
    this.transitioning = false
    this.syncModeFromHour()
  }

  private syncModeFromHour(): void {
    // 计算当前时刻对应的夜间程度 0..1
    const isDark = this.hour >= 19.0 || this.hour < 5.8
    this.mode = isDark ? 'night' : 'day'
    if (this.hour >= 19.5 || this.hour <= 5.2) this.blend = 1
    else if (this.hour >= 7.2 && this.hour <= 17.2) this.blend = 0
    else if (this.hour > 17.2 && this.hour < 19.5) this.blend = (this.hour - 17.2) / 2.3
    else this.blend = 1 - (this.hour - 5.2) / 2.0
  }

  update(dtSec: number): void {
    if (this.presetTransition) {
      const pt = this.presetTransition
      pt.elapsed = Math.min(this.durationSec, pt.elapsed + dtSec)
      const k = this.durationSec > 0 ? pt.elapsed / this.durationSec : 1
      // 最短环路方向插值时刻
      let diff = pt.toHour - pt.fromHour
      if (diff > 12) diff -= 24
      else if (diff < -12) diff += 24
      this.hour = (((pt.fromHour + diff * k) % 24) + 24) % 24
      this.syncModeFromHour()
      if (pt.elapsed >= this.durationSec) {
        this.hour = pt.toHour
        this.presetTransition = null
        this.transitioning = false
      }
      return
    }

    if (this.transitioning && this.useBinaryBlend) {
      const target = this.mode === 'night' ? 1 : 0
      const step = dtSec / this.durationSec
      if (this.blend < target) this.blend = Math.min(target, this.blend + step)
      else this.blend = Math.max(target, this.blend - step)
      this.hour = lerp(DAY_CHANNELS.hour, NIGHT_CHANNELS.hour, this.blend)
      if (this.blend === target) this.transitioning = false
      return
    }

    if (this.autoCycle && this.cycleDurationSec > 0) {
      this.useBinaryBlend = false
      this.hour = (this.hour + (dtSec / this.cycleDurationSec) * 24) % 24
      this.syncModeFromHour()
    }
  }

  get isNight(): boolean {
    return this.blend >= 0.5
  }

  get isAnimating(): boolean {
    return this.transitioning
  }

  /** 当前时间格式化字符串，如 "17:42" */
  get clockText(): string {
    const totalMin = Math.floor(((this.hour % 24) + 24) % 24 * 60)
    const hh = String(Math.floor(totalMin / 60) % 24).padStart(2, '0')
    const mm = String(totalMin % 60).padStart(2, '0')
    return `${hh}:${mm}`
  }

  /** 当前时段中文描述 */
  get periodLabel(): string {
    const h = this.hour
    if (h >= 5.3 && h < 7.5) return '清晨朝霞'
    if (h >= 7.5 && h < 16.6) return '晴朗白昼'
    if (h >= 16.6 && h < 18.6) return '金色夕阳'
    if (h >= 18.6 && h < 19.8) return '蓝调暮色'
    return '静谧夜晚'
  }

  /** 当前各通道采样（写入预分配对象并返回同一引用，主循环零对象分配）。 */
  sample(): DayNightChannels {
    const c = this.sampled
    if (this.useBinaryBlend) {
      const t = this.blend
      c.ambient = lerp(DAY_CHANNELS.ambient, NIGHT_CHANNELS.ambient, t)
      c.sun = lerp(DAY_CHANNELS.sun, NIGHT_CHANNELS.sun, t)
      c.strips = lerp(DAY_CHANNELS.strips, NIGHT_CHANNELS.strips, t)
      c.cabinPoint = lerp(DAY_CHANNELS.cabinPoint, NIGHT_CHANNELS.cabinPoint, t)
      c.screen = lerp(DAY_CHANNELS.screen, NIGHT_CHANNELS.screen, t)
      c.windowWorld = lerp(DAY_CHANNELS.windowWorld, NIGHT_CHANNELS.windowWorld, t)
      c.townLights = lerp(DAY_CHANNELS.townLights, NIGHT_CHANNELS.townLights, t)
      c.glassReflect = lerp(DAY_CHANNELS.glassReflect, NIGHT_CHANNELS.glassReflect, t)
      c.hour = this.hour
      c.sunElevation = lerp(DAY_CHANNELS.sunElevation, NIGHT_CHANNELS.sunElevation, t)
      c.sunAzimuth = lerp(DAY_CHANNELS.sunAzimuth, NIGHT_CHANNELS.sunAzimuth, t)
      lerpRgb(c.sunColor, DAY_CHANNELS.sunColor, NIGHT_CHANNELS.sunColor, t)
      lerpRgb(c.skyTop, DAY_CHANNELS.skyTop, NIGHT_CHANNELS.skyTop, t)
      lerpRgb(c.skyMid, DAY_CHANNELS.skyMid, NIGHT_CHANNELS.skyMid, t)
      lerpRgb(c.skyHorizon, DAY_CHANNELS.skyHorizon, NIGHT_CHANNELS.skyHorizon, t)
      lerpRgb(c.atmosphereTint, DAY_CHANNELS.atmosphereTint, NIGHT_CHANNELS.atmosphereTint, t)
      c.stars = lerp(DAY_CHANNELS.stars, NIGHT_CHANNELS.stars, t)
      c.envIntensity = lerp(DAY_CHANNELS.envIntensity, NIGHT_CHANNELS.envIntensity, t)
      return c
    }

    const h = ((this.hour % 24) + 24) % 24
    let a = KEYFRAMES[0]!
    let b = KEYFRAMES[KEYFRAMES.length - 1]!
    for (let i = 0; i < KEYFRAMES.length - 1; i++) {
      const k0 = KEYFRAMES[i]!
      const k1 = KEYFRAMES[i + 1]!
      if (h >= k0.hour && h <= k1.hour) {
        a = k0
        b = k1
        break
      }
    }
    const span = Math.max(1e-4, b.hour - a.hour)
    const u = (h - a.hour) / span
    // smoothstep 柔和关键帧拐点
    const t = u * u * (3 - 2 * u)

    c.ambient = lerp(a.ambient, b.ambient, t)
    c.sun = lerp(a.sun, b.sun, t)
    c.strips = lerp(a.strips, b.strips, t)
    c.cabinPoint = lerp(a.cabinPoint, b.cabinPoint, t)
    c.screen = lerp(a.screen, b.screen, t)
    c.windowWorld = lerp(a.windowWorld, b.windowWorld, t)
    c.townLights = lerp(a.townLights, b.townLights, t)
    c.glassReflect = lerp(a.glassReflect, b.glassReflect, t)
    c.hour = h
    c.sunElevation = lerp(a.sunElevation, b.sunElevation, t)
    c.sunAzimuth = lerp(a.sunAzimuth, b.sunAzimuth, t)
    lerpRgb(c.sunColor, a.sunColor, b.sunColor, t)
    lerpRgb(c.skyTop, a.skyTop, b.skyTop, t)
    lerpRgb(c.skyMid, a.skyMid, b.skyMid, t)
    lerpRgb(c.skyHorizon, a.skyHorizon, b.skyHorizon, t)
    lerpRgb(c.atmosphereTint, a.atmosphereTint, b.atmosphereTint, t)
    c.stars = lerp(a.stars, b.stars, t)
    c.envIntensity = lerp(a.envIntensity, b.envIntensity, t)
    return c
  }
}
