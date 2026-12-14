/**
 * HUD（PRD §4.1/§4.4）：
 * - 顶部左：实时动态徽标（车厢 · 实时车速 · 24h 时间时段 · 窗外地貌与下一站）
 * - 顶部右：一键静音/车厢音效开关 + 菜单按钮
 * - 菜单面板：快速靠窗入座/车内跳转、24h 时间流逝与时段选择、5 大窗外地形与进站体验、画质、模式
 * - 入座态专属悬浮「起身」按钮（≥48px 热区）
 * - 全部热区 >= 48px；safe-area + 100dvh 由 style.css 保证
 */

import type { TimePreset } from '../interaction/dayNight'
import type { BiomeId } from '../world/windowWorld'

export interface JumpPoint {
  id: string
  name: string
  x: number
  z: number
  yaw: number
}

export interface HudCallbacks {
  onJump(p: JumpPoint): void
  onSitWindow(): void
  onStandUp(): void
  onToggleDayNight(): void
  onToggleAutoTime(): void
  onTimePreset(p: TimePreset): void
  onBiome(b: BiomeId | 'auto'): void
  onStationStop(): void
  onToggleSound(): void
  onQuality(q: 'auto' | 'low' | 'mid' | 'high'): void
  onToggleFly(): void
  onToggleDemo(): void
  onFullscreen(): void
}

export interface HudState {
  night: boolean
  autoTime: boolean
  fly: boolean
  demo: boolean
  sound: boolean
  quality: 'auto' | 'low' | 'mid' | 'high'
  biomeMode: BiomeId | 'auto'
  seatedLabel: string | null
  speedKmh: number
  clockText: string
  periodLabel: string
  biomeLabel: string
  stationLabel: string
}

const el = (tag: string, cls: string, text?: string): HTMLElement => {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

export const JUMP_POINTS: JumpPoint[] = [
  { id: 'front', name: '前部客室', x: 0.12, z: 7.5, yaw: 0 },
  { id: 'boiler', name: '电茶炉', x: -0.45, z: -4.32, yaw: Math.PI / 2 },
  { id: 'vanity', name: '盥洗台', x: 0.35, z: -7.48, yaw: -Math.PI / 2 },
  { id: 'vestibule', name: '通过台', x: 0, z: 10.2, yaw: Math.PI },
]

export class Hud {
  readonly root: HTMLElement
  readonly joyEl: HTMLElement
  readonly knobEl: HTMLElement
  private badgeLine1: HTMLElement
  private badgeLine2: HTMLElement
  private menuEl: HTMLElement
  private targetLabel: HTMLElement
  private standBtn: HTMLElement
  private hintEl: HTMLElement
  private soundQuickBtn: HTMLElement
  private autoTimeBtn: HTMLElement
  private flyBtn: HTMLElement
  private demoBtn: HTMLElement
  private soundMenuBtn: HTMLElement
  private qualityBtns = new Map<string, HTMLElement>()
  private biomeBtns = new Map<string, HTMLElement>()
  private toastEl: HTMLElement
  private targetTimer = 0
  /** updateState 脏检查基准（主循环每帧调用，无变化时零 DOM 写） */
  private lastKey = ''

  constructor(
    private isTouch: boolean,
    private cb: HudCallbacks,
  ) {
    this.root = document.getElementById('app') ?? document.body

    // 顶部左：实时车速、时刻与窗外地貌状态徽标
    const badge = el('div', 'hud', '')
    badge.id = 'badge'
    this.badgeLine1 = el('div', 'line1', '05车 二等座 · 350 km/h · 10:30')
    this.badgeLine2 = el('div', 'line2', '窗外：江南水乡 · 下一站：江南新城')
    badge.append(this.badgeLine1, this.badgeLine2)
    this.root.append(badge)

    // 顶部右：快捷车厢音效按钮 + 菜单按钮
    const menuWrap = el('div', 'hud', '')
    menuWrap.id = 'menu-wrap'
    this.soundQuickBtn = el('button', 'hud-btn', '静音')
    this.soundQuickBtn.setAttribute('aria-label', '切换车厢环境音')
    this.soundQuickBtn.addEventListener('click', () => this.cb.onToggleSound())
    const menuBtn = el('button', 'hud-btn', '菜单')
    menuBtn.addEventListener('click', () => this.toggleMenu())
    menuWrap.append(this.soundQuickBtn, menuBtn)
    this.root.append(menuWrap)

    // 菜单面板（移动端可滚动，热区全部 >= 48px）
    this.menuEl = el('div', 'hidden', '')
    this.menuEl.id = 'menu'
    const buildSection = (title: string): HTMLElement => {
      this.menuEl.append(el('h3', '', title))
      const row = el('div', 'row', '')
      this.menuEl.append(row)
      return row
    }

    // 1) 乘车位置与快速入座
    const jumpRow = buildSection('乘车与位置')
    const sitBtn = el('button', 'hud-btn primary', '靠窗入座(6F)')
    sitBtn.addEventListener('click', () => {
      this.cb.onSitWindow()
      this.toggleMenu(false)
    })
    jumpRow.append(sitBtn)
    for (const p of JUMP_POINTS) {
      const b = el('button', 'hud-btn', p.name)
      b.addEventListener('click', () => {
        this.cb.onJump(p)
        this.toggleMenu(false)
      })
      jumpRow.append(b)
    }

    // 2) 24h 时间与天光
    const timeRow = buildSection('时间与光影')
    this.autoTimeBtn = el('button', 'hud-btn', '时间流逝')
    this.autoTimeBtn.addEventListener('click', () => this.cb.onToggleAutoTime())
    timeRow.append(this.autoTimeBtn)
    const presets: [TimePreset, string][] = [
      ['dawn', '清晨'],
      ['day', '白昼'],
      ['sunset', '金色夕阳'],
      ['dusk', '蓝调'],
      ['night', '夜晚'],
    ]
    for (const [preset, label] of presets) {
      const b = el('button', 'hud-btn', label)
      b.addEventListener('click', () => this.cb.onTimePreset(preset))
      timeRow.append(b)
    }

    // 3) 窗外地形地貌与站点停靠
    const biomeRow = buildSection('窗外地形与站点')
    const biomeItems: [BiomeId | 'auto', string][] = [
      ['auto', '自动巡礼'],
      ['waterTown', '江南水乡'],
      ['riverBridge', '跨江大桥'],
      ['hillsTunnel', '翠微丘陵'],
      ['windPlains', '风电麦原'],
      ['metroCity', '现代都市'],
    ]
    for (const [id, label] of biomeItems) {
      const b = el('button', 'hud-btn', label)
      b.addEventListener('click', () => this.cb.onBiome(id))
      this.biomeBtns.set(id, b)
      biomeRow.append(b)
    }
    const stopBtn = el('button', 'hud-btn', '前方进站停靠')
    stopBtn.addEventListener('click', () => {
      this.cb.onStationStop()
      this.toggleMenu(false)
    })
    biomeRow.append(stopBtn)

    // 4) 画质档位
    const qRow = buildSection('画质（安卓性能分级）')
    for (const q of ['auto', 'low', 'mid', 'high'] as const) {
      const b = el('button', 'hud-btn', q === 'auto' ? '自动' : q === 'low' ? '低' : q === 'mid' ? '中' : '高')
      b.addEventListener('click', () => this.cb.onQuality(q))
      this.qualityBtns.set(q, b)
      qRow.append(b)
    }

    // 5) 模式与辅助
    const flyRow = buildSection('模式与系统')
    this.soundMenuBtn = el('button', 'hud-btn', '车厢音效')
    this.soundMenuBtn.addEventListener('click', () => this.cb.onToggleSound())
    this.flyBtn = el('button', 'hud-btn', '自由飞行')
    this.flyBtn.addEventListener('click', () => this.cb.onToggleFly())
    this.demoBtn = el('button', 'hud-btn', '常亮演示')
    this.demoBtn.addEventListener('click', () => this.cb.onToggleDemo())
    const fsBtn = el('button', 'hud-btn', '全屏')
    fsBtn.addEventListener('click', () => this.cb.onFullscreen())
    flyRow.append(this.soundMenuBtn, this.flyBtn, this.demoBtn, fsBtn)
    this.root.append(this.menuEl)

    // 底部：入座态「起身」按钮 + 目标提示 + 键位说明
    const bottom = el('div', 'hud', '')
    bottom.id = 'bottom'
    this.standBtn = el('button', 'hud-btn stand-pill hidden', '起身返回过道')
    this.standBtn.addEventListener('click', () => this.cb.onStandUp())
    this.targetLabel = el('div', '', '')
    this.targetLabel.id = 'target-label'
    this.hintEl = el('div', '', '')
    this.hintEl.id = 'hint'
    this.setHintText()
    const x = el('span', 'x', '×')
    x.addEventListener('click', () => {
      this.hintEl.style.display = 'none'
    })
    this.hintEl.append(x)
    bottom.append(this.standBtn, this.targetLabel, this.hintEl)
    this.root.append(bottom)

    // toast 容器
    const toasts = el('div', 'hud', '')
    toasts.id = 'toasts'
    this.root.append(toasts)
    this.toastEl = toasts

    // 竖屏提示（非阻断）
    if (this.isTouch) {
      const tip = el('div', 'hud', '')
      tip.id = 'portrait-tip'
      tip.append(el('span', '', '横屏体验更佳'))
      const tx = el('span', 'x', '×')
      tx.addEventListener('click', () => (tip.style.display = 'none'))
      tip.append(tx)
      this.root.append(tip)
      const update = (): void => {
        const portrait = window.innerHeight > window.innerWidth
        tip.style.display = portrait ? 'flex' : 'none'
      }
      update()
      window.setTimeout(() => (tip.style.display = 'none'), 6000)
      window.addEventListener('orientationchange', update)
      window.addEventListener('resize', update)
    }

    // 右下角快捷按钮（移动端）
    if (this.isTouch) {
      const corner = el('div', 'hud', '')
      corner.id = 'corner'
      const sitQuick = el('button', 'hud-btn', '座')
      sitQuick.setAttribute('aria-label', '靠窗入座或起身')
      sitQuick.addEventListener('click', () => {
        if (!this.standBtn.classList.contains('hidden')) this.cb.onStandUp()
        else this.cb.onSitWindow()
      })
      const night = el('button', 'hud-btn', '◐')
      night.setAttribute('aria-label', '时段切换')
      night.addEventListener('click', () => this.cb.onToggleDayNight())
      const fs = el('button', 'hud-btn', '⛶')
      fs.setAttribute('aria-label', '全屏')
      fs.addEventListener('click', () => this.cb.onFullscreen())
      corner.append(sitQuick, night, fs)
      this.root.append(corner)
    }

    // 虚拟摇杆
    this.joyEl = el('div', '', '')
    this.joyEl.id = 'joy'
    this.knobEl = el('div', 'knob', '')
    this.joyEl.append(this.knobEl)
    this.root.append(this.joyEl)
    if (this.isTouch) this.joyEl.style.display = 'block'
  }

  private setHintText(): void {
    const txt = this.isTouch
      ? '摇杆移动 · 右侧滑视角 · 点击坐垫入座 · 点击桌板/窗帘/茶炉交互'
      : 'WASD 移动 · 点击坐垫入座 · 点击/E 交互(桌板/靠背/窗帘/茶炉) · N 昼夜 · F 飞行'
    this.hintEl.prepend(document.createTextNode(txt + '  '))
  }

  toggleMenu(force?: boolean): void {
    const show = force ?? this.menuEl.classList.contains('hidden')
    this.menuEl.classList.toggle('hidden', !show)
  }

  get menuOpen(): boolean {
    return !this.menuEl.classList.contains('hidden')
  }

  toast(text: string, ms = 2200): void {
    const t = el('div', 'toast', text)
    this.toastEl.append(t)
    window.setTimeout(() => t.remove(), ms)
  }

  showTarget(text: string): void {
    this.targetLabel.textContent = text
    this.targetLabel.classList.add('show')
    if (this.targetTimer) window.clearTimeout(this.targetTimer)
    this.targetTimer = window.setTimeout(() => this.targetLabel.classList.remove('show'), 1800)
  }

  /** 主循环每帧调用；内部复合键脏检查，状态未变化时零 DOM 写。 */
  updateState(s: HudState): void {
    const spd = Math.round(s.speedKmh)
    const key =
      `${spd}|${s.clockText}|${s.periodLabel}|${s.biomeLabel}|${s.stationLabel}|` +
      `${s.seatedLabel ?? ''}|${s.night}|${s.autoTime}|${s.fly}|${s.demo}|${s.sound}|${s.quality}|${s.biomeMode}`
    if (key === this.lastKey) return
    this.lastKey = key

    this.badgeLine1.textContent = `05车 二等座 · ${spd} km/h · ${s.clockText} ${s.periodLabel}`
    this.badgeLine2.textContent = `窗外：${s.biomeLabel} · ${s.stationLabel}`

    if (s.seatedLabel) {
      this.standBtn.textContent = `已入座 ${s.seatedLabel} · 点击起身`
      this.standBtn.classList.remove('hidden')
    } else {
      this.standBtn.classList.add('hidden')
    }

    this.soundQuickBtn.textContent = s.sound ? '音效:开' : '静音'
    this.soundQuickBtn.classList.toggle('on', s.sound)
    this.soundMenuBtn.classList.toggle('on', s.sound)
    this.autoTimeBtn.classList.toggle('on', s.autoTime)
    this.flyBtn.classList.toggle('on', s.fly)
    this.demoBtn.classList.toggle('on', s.demo)
    for (const [q, b] of this.qualityBtns) b.classList.toggle('on', q === s.quality)
    for (const [bm, b] of this.biomeBtns) b.classList.toggle('on', bm === s.biomeMode)
  }
}
