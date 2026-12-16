/**
 * 触摸控制（PRD §4.1）：左下大激活区动态摇杆 + 其余区域拖动视角 + 单击交互。
 * - 全部 Pointer Events（pointerType === 'touch'），canvas touch-action:none
 * - 300ms 内双击只算一次点击（防误触连发）
 * - 摇杆：静止盘仅是视觉提示（pointer-events:none，见 style.css），按下
 *   左区（≈45% 宽 × 下半屏，classifyTouch）任意处在指下生成摇杆，抬指消失
 *   ——激活区远大于可视盘，「按不到可视摇杆」类问题不存在
 * - 左/右手势在 pointerdown 一次性互斥判定（TouchRouter 单占槽），
 *   一指摇杆 + 一指视角可同时进行
 */

import { clampJoyCenter, isInsideRestingJoy, TouchRouter, type TouchZoneGeometry } from './touchRouter'

export interface TouchCallbacks {
  onMove(nx: number, ny: number): void // 摇杆归一化向量（x 右正，y 前正）
  onLook(dx: number, dy: number): void // 视角增量（px）
  onTap(clientX: number, clientY: number): void
  onActivity(): void
}

const JOY_RADIUS = 54
const DEAD_ZONE = 0.14
const TAP_MOVE_PX = 12
const TAP_MS = 300
const DOUBLE_TAP_MS = 300

export class TouchControls {
  active = false
  private seatedMode = false
  private router = new TouchRouter()
  private stickOrigin = { x: 0, y: 0 }
  private moveTap = { x: 0, y: 0, t: 0, id: -1, dragged: false }
  private lookLast = { x: 0, y: 0 }
  private tapStart = { x: 0, y: 0, t: 0, id: -1 }
  private lastTapTime = 0
  private lastHandledEvent: Event | null = null

  constructor(
    private canvas: HTMLCanvasElement,
    private joyEl: HTMLElement,
    private knobEl: HTMLElement,
    private cb: TouchCallbacks,
  ) {
    canvas.addEventListener('pointerdown', this.onDown)
    canvas.addEventListener('pointermove', this.onMove)
    canvas.addEventListener('pointerup', this.onUp)
    canvas.addEventListener('pointercancel', this.onUp)
    // 当 setPointerCapture 被浏览器拒绝或释放时，手指滑到 HUD 按钮上抬起不会命中 canvas；
    // 在 window 层兜底监听 move/up/cancel + 失焦复位，彻底杜绝 TouchRouter 槽位泄漏导致摇杆失效。
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pointermove', this.onMove)
      window.addEventListener('pointerup', this.onUp)
      window.addEventListener('pointercancel', this.onUp)
      window.addEventListener('blur', this.resetAll)
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', this.onVisChange)
    }
  }

  /** 同步入座状态：入座后将摇杆触发区收敛至左下静止圆盘，释放全屏单指自由环顾与点击交互。 */
  setSeated(seated: boolean): void {
    if (this.seatedMode === seated) return
    this.seatedMode = seated
    this.joyEl.classList?.toggle?.('seated', seated)
  }

  /** 当下画布几何（尺寸 + 安全区 insets）。 */
  private geometry(): TouchZoneGeometry {
    const cs = getComputedStyle(document.documentElement)
    const px = (name: string): number => parseFloat(cs.getPropertyValue(name)) || 0
    return {
      width: this.canvas.clientWidth,
      height: this.canvas.clientHeight,
      safeTop: px('--safe-top'),
      safeRight: px('--safe-right'),
      safeBottom: px('--safe-bottom'),
      safeLeft: px('--safe-left'),
    }
  }

  private resetJoyDom(): void {
    this.knobEl.style.transform = 'translate(-50%, -50%)'
    // 回静止位：清掉动态摇杆的内联定位，CSS 布局（含 safe-area）接管——
    // 静止位唯一权威源是 CSS，布局变化（URL bar 展开收起/旋转）自动跟随
    this.joyEl.classList.remove('dynamic')
    this.joyEl.style.left = ''
    this.joyEl.style.top = ''
    this.joyEl.style.bottom = ''
    this.joyEl.style.opacity = ''
  }

  /** 强制释放全部触点槽并归零摇杆（窗口失焦/切后台自愈）。 */
  resetAll = (): void => {
    const hadMove = this.router.stickPointer !== null
    this.router.reset()
    if (hadMove) {
      this.cb.onMove(0, 0)
      this.resetJoyDom()
    }
  }

  private onVisChange = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState && document.visibilityState !== 'visible') {
      this.resetAll()
    }
  }

  private onDown = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse') return
    this.active = true
    this.cb.onActivity()
    const geom = this.geometry()
    const role = this.router.route(e.pointerId, e.clientX, e.clientY, geom, this.seatedMode)
    this.capture(e.pointerId)
    if (role === 'move') {
      this.stickOrigin = { x: e.clientX, y: e.clientY }
      this.moveTap = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId, dragged: false }
      const c = clampJoyCenter(e.clientX, e.clientY, geom, JOY_RADIUS)
      this.joyEl.classList.add('dynamic')
      this.positionJoy(c.x, c.y)
      this.joyEl.style.opacity = '1'
    } else if (role === 'look') {
      this.lookLast = { x: e.clientX, y: e.clientY }
      this.tapStart = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId }
    }
  }

  private onMove = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse' || this.lastHandledEvent === e) return
    this.lastHandledEvent = e
    if (this.router.roleOf(e.pointerId) === 'move') {
      let dx = e.clientX - this.stickOrigin.x
      let dy = e.clientY - this.stickOrigin.y
      const dist = Math.hypot(dx, dy)
      if (dist >= TAP_MOVE_PX) this.moveTap.dragged = true
      if (dist > JOY_RADIUS) {
        dx = (dx / dist) * JOY_RADIUS
        dy = (dy / dist) * JOY_RADIUS
      }
      this.knobEl.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`
      let nx = dx / JOY_RADIUS
      let ny = -dy / JOY_RADIUS
      const nl = Math.hypot(nx, ny)
      if (nl < DEAD_ZONE) {
        nx = 0
        ny = 0
      } else if (nl > 1) {
        nx /= nl
        ny /= nl
      }
      this.cb.onMove(nx, ny)
    } else if (this.router.roleOf(e.pointerId) === 'look') {
      const dx = e.clientX - this.lookLast.x
      const dy = e.clientY - this.lookLast.y
      this.lookLast = { x: e.clientX, y: e.clientY }
      if (dx !== 0 || dy !== 0) this.cb.onLook(dx, dy)
    }
  }

  /** best-effort 指针捕获：捕获是增强不是前提（保证 move 不被浏览器截走），
   * 失败只降级事件连续性，绝不冒泡中断交互。 */
  private capture(pointerId: number): void {
    try {
      this.canvas.setPointerCapture?.(pointerId)
    } catch {
      // Android Chrome：指针已被浏览器接管/回收时抛 InvalidStateError——忽略
    }
  }

  private onUp = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse' || this.lastHandledEvent === e) return
    this.lastHandledEvent = e
    const role = this.router.release(e.pointerId)
    if (role === 'move') {
      this.cb.onMove(0, 0)
      this.resetJoyDom()
      // 竖屏下左下动态区（y >= 50%）覆盖大量近处座椅坐垫/脚踏：若手指在静止摇杆盘以外原地轻点（零拖拽），转发为场景点击交互！
      const now = performance.now()
      const dt = now - this.moveTap.t
      const dist = Math.hypot(e.clientX - this.moveTap.x, e.clientY - this.moveTap.y)
      if (
        e.pointerId === this.moveTap.id &&
        !this.moveTap.dragged &&
        dt < TAP_MS &&
        dist < TAP_MOVE_PX &&
        !isInsideRestingJoy(this.moveTap.x, this.moveTap.y, this.geometry()) &&
        now - this.lastTapTime > DOUBLE_TAP_MS
      ) {
        this.lastTapTime = now
        this.cb.onTap(e.clientX, e.clientY)
      }
    } else if (role === 'look') {
      const now = performance.now()
      const dt = now - this.tapStart.t
      const dist = Math.hypot(e.clientX - this.tapStart.x, e.clientY - this.tapStart.y)
      if (e.pointerId === this.tapStart.id && dt < TAP_MS && dist < TAP_MOVE_PX && now - this.lastTapTime > DOUBLE_TAP_MS) {
        this.lastTapTime = now
        this.cb.onTap(e.clientX, e.clientY)
      }
    }
  }

  private positionJoy(cx: number, cy: number): void {
    const half = this.joyEl.offsetWidth / 2 || JOY_RADIUS
    this.joyEl.style.left = `${cx - half}px`
    this.joyEl.style.top = `${cy - half}px`
    this.joyEl.style.bottom = 'auto'
  }

  dispose(): void {
    this.canvas.removeEventListener?.('pointerdown', this.onDown)
    this.canvas.removeEventListener?.('pointermove', this.onMove)
    this.canvas.removeEventListener?.('pointerup', this.onUp)
    this.canvas.removeEventListener?.('pointercancel', this.onUp)
    if (typeof window !== 'undefined') {
      window.removeEventListener?.('pointermove', this.onMove)
      window.removeEventListener?.('pointerup', this.onUp)
      window.removeEventListener?.('pointercancel', this.onUp)
      window.removeEventListener?.('blur', this.resetAll)
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener?.('visibilitychange', this.onVisChange)
    }
  }
}
