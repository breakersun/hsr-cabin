/**
 * 桌面控制（PRD §4.2 + 沙盒 iframe 优雅降级）：
 * - 标准独立标签页：WASD + Pointer Lock 鼠标视角 + Shift 跑 + 点击/E 交互 + F 自由飞 + N 昼夜 + Esc 菜单
 * - 沙盒预览 iframe（无 allow-pointer-lock 权限）：捕获 SecurityError / Promise rejection 绝不弹红框报错，
 *   自动无缝切换为「按住鼠标拖拽转视角 + 鼠标光标悬停高亮 + 直接点击物件交互 + WASD 移动」
 */

export interface DesktopCallbacks {
  onLook(dx: number, dy: number): void
  onInteract(): void
  /** 沙盒无指针锁定模式下：按鼠标光标实际坐标点击交互 */
  onInteractAt?(clientX: number, clientY: number): void
  /** 沙盒无指针锁定模式下：记录最新光标坐标供悬停高亮拾取 */
  onCursorMove?(clientX: number, clientY: number): void
  /** 首次检测到沙盒禁用 Pointer Lock 时一次性通知 HUD 提示 */
  onPointerLockBlocked?(): void
  onToggleFly(): void
  onToggleDayNight(): void
  onMenu(): void
  onActivity(): void
}

/**
 * 安全请求 Pointer Lock：同时拦截同步异常（老内核）与异步 Promise Rejection（Chromium 115+ 沙盒 iframe），
 * 杜绝未捕获 SecurityError 冒泡至 window.onerror / unhandledrejection 触发错误横幅。
 */
export function safeRequestPointerLock(el: HTMLElement, onBlocked?: () => void): void {
  if (typeof el.requestPointerLock !== 'function') {
    onBlocked?.()
    return
  }
  try {
    const res: unknown = el.requestPointerLock()
    if (res && typeof (res as Promise<unknown>).catch === 'function') {
      ;(res as Promise<unknown>).catch(() => {
        onBlocked?.()
      })
    }
  } catch {
    onBlocked?.()
  }
}

/** 解锁归因（真机反馈 #4：意外解锁需区分良性失焦与真异常）。 */
export type UnlockCause = 'escape' | 'blur' | 'unexpected'

/** 纯函数（vitest 直测）。wasLocked=false（本来就没锁）返回 null。 */
export function classifyUnlock(
  wasLocked: boolean,
  msSinceEscape: number,
  visible: boolean,
  focused: boolean,
): UnlockCause | null {
  if (!wasLocked) return null
  if (msSinceEscape <= 150) return 'escape'
  if (!visible || !focused) return 'blur'
  return 'unexpected'
}

const DRAG_THRESHOLD_PX = 5
/** 触摸后移动端浏览器合成 mousedown/mouseup/click 的抑制窗口（ms），杜绝单击入座/起身连发两次而无法起身 */
const TOUCH_MOUSE_GUARD_MS = 800

export class DesktopControls {
  active = false
  /** 当前环境是否因沙盒 iframe 等策略禁用了 Pointer Lock */
  pointerLockBlocked = false
  private keys = new Set<string>()
  private locked = false
  private lastEscapeAt = 0
  private lastTouchAt = -Infinity
  private dragging = false
  private dragMoved = false
  private suppressNextClick = false
  private dragStart = { x: 0, y: 0 }
  private dragLast = { x: 0, y: 0 }
  private blockNotified = false
  /** 最近一次解锁归因（null = 未发生/已消费）：unexpected 供 app 层报警落盘 */
  unlockCause: UnlockCause | null = null
  /** 真机取证钩子（反馈 #5）：IME 组合键（e.key='Process'/kc229）检测 */
  onImeKey: (() => void) | null = null
  private imeReported = false
  /** input() 复用对象（主循环每帧调用，避免每帧分配） */
  private inputState = { forward: 0, strafe: 0, run: false, lift: 0 }

  constructor(
    private canvas: HTMLCanvasElement,
    private cb: DesktopCallbacks,
  ) {
    window.addEventListener('keydown', this.onKeyDown)
    window.addEventListener('keyup', this.onKeyUp)
    window.addEventListener('pointerdown', this.onPointerTouch)
    window.addEventListener('pointerup', this.onPointerTouch)
    window.addEventListener('mouseup', this.onMouseUp)
    canvas.addEventListener('mousedown', this.onMouseDown)
    canvas.addEventListener('click', this.onClick)
    document.addEventListener('pointerlockchange', this.onLockChange)
    document.addEventListener('pointerlockerror', this.onLockError)
    document.addEventListener('mousemove', this.onMouseMove)
  }

  get pointerLocked(): boolean {
    return this.locked
  }

  private onPointerTouch = (e: PointerEvent): void => {
    if (e.pointerType && e.pointerType !== 'mouse') {
      this.lastTouchAt = performance.now()
      this.dragging = false
      this.dragMoved = false
    }
  }

  private isRecentTouch(): boolean {
    return performance.now() - this.lastTouchAt < TOUCH_MOUSE_GUARD_MS
  }

  private markBlocked = (): void => {
    this.pointerLockBlocked = true
    if (!this.blockNotified) {
      this.blockNotified = true
      this.cb.onPointerLockBlocked?.()
    }
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if ((e.isComposing || e.keyCode === 229) && !this.imeReported) {
      this.imeReported = true
      this.onImeKey?.()
    }
    this.active = true
    this.cb.onActivity()
    const k = e.key.toLowerCase()
    this.keys.add(k)
    if (k === 'f') this.cb.onToggleFly()
    else if (k === 'n') this.cb.onToggleDayNight()
    else if (k === 'e') this.cb.onInteract()
    else if (k === 'escape') {
      this.lastEscapeAt = performance.now()
      this.cb.onMenu()
    } else if (k === 'm') this.cb.onMenu()
    if (['w', 'a', 's', 'd', 'shift', ' ', 'e', 'f', 'n'].includes(k)) e.preventDefault()
  }

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.key.toLowerCase())
  }

  private onMouseDown = (e: MouseEvent): void => {
    if (this.isRecentTouch()) return
    if (e.button !== 0 || this.locked) return
    this.active = true
    this.dragging = true
    this.dragMoved = false
    this.dragStart.x = e.clientX
    this.dragStart.y = e.clientY
    this.dragLast.x = e.clientX
    this.dragLast.y = e.clientY
  }

  private onMouseUp = (): void => {
    if (this.isRecentTouch()) return
    if (this.dragging && this.dragMoved) {
      this.suppressNextClick = true
    }
    this.dragging = false
    this.dragMoved = false
  }

  private onClick = (e: MouseEvent): void => {
    if (this.isRecentTouch()) return
    this.active = true
    if (this.suppressNextClick) {
      this.suppressNextClick = false
      return
    }
    if (this.locked) {
      this.cb.onInteract()
      return
    }
    if (this.pointerLockBlocked) {
      if (this.cb.onInteractAt) this.cb.onInteractAt(e.clientX, e.clientY)
      else this.cb.onInteract()
      return
    }
    const cx = e.clientX
    const cy = e.clientY
    safeRequestPointerLock(this.canvas, () => {
      this.markBlocked()
      if (this.cb.onInteractAt) this.cb.onInteractAt(cx, cy)
      else this.cb.onInteract()
    })
  }

  private onLockError = (): void => {
    this.markBlocked()
  }

  private onLockChange = (): void => {
    const was = this.locked
    this.locked = document.pointerLockElement === this.canvas
    if (this.locked) {
      this.pointerLockBlocked = false
      this.dragging = false
    } else {
      this.unlockCause = classifyUnlock(
        was,
        performance.now() - this.lastEscapeAt,
        document.visibilityState === 'visible',
        document.hasFocus(),
      )
      this.keys.clear()
    }
  }

  private onMouseMove = (e: MouseEvent): void => {
    if (this.isRecentTouch()) return
    if (this.locked) {
      this.cb.onActivity()
      this.cb.onLook(e.movementX, e.movementY)
      return
    }
    if (this.dragging) {
      const dx = e.clientX - this.dragLast.x
      const dy = e.clientY - this.dragLast.y
      this.dragLast.x = e.clientX
      this.dragLast.y = e.clientY
      if (!this.dragMoved) {
        if (Math.hypot(e.clientX - this.dragStart.x, e.clientY - this.dragStart.y) >= DRAG_THRESHOLD_PX) {
          this.dragMoved = true
        }
      }
      if (this.dragMoved) {
        this.cb.onActivity()
        this.cb.onLook(dx, dy)
      }
      return
    }
    if (this.pointerLockBlocked) {
      this.cb.onCursorMove?.(e.clientX, e.clientY)
    }
  }

  /** 采样移动输入（写入预分配对象并返回同一引用，主循环零分配）。 */
  input(): { forward: number; strafe: number; run: boolean; lift: number } {
    let f = 0
    let s = 0
    if (this.keys.has('w') || this.keys.has('arrowup')) f += 1
    if (this.keys.has('s') || this.keys.has('arrowdown')) f -= 1
    if (this.keys.has('d') || this.keys.has('arrowright')) s += 1
    if (this.keys.has('a') || this.keys.has('arrowleft')) s -= 1
    let lift = 0
    if (this.keys.has('q')) lift += 1
    if (this.keys.has('r')) lift -= 1
    const st = this.inputState
    st.forward = f
    st.strafe = s
    st.run = this.keys.has('shift')
    st.lift = lift
    return st
  }

  dispose(): void {
    window.removeEventListener?.('keydown', this.onKeyDown)
    window.removeEventListener?.('keyup', this.onKeyUp)
    window.removeEventListener?.('pointerdown', this.onPointerTouch)
    window.removeEventListener?.('pointerup', this.onPointerTouch)
    window.removeEventListener?.('mouseup', this.onMouseUp)
    this.canvas.removeEventListener?.('mousedown', this.onMouseDown)
    this.canvas.removeEventListener?.('click', this.onClick)
    document.removeEventListener?.('pointerlockchange', this.onLockChange)
    document.removeEventListener?.('pointerlockerror', this.onLockError)
    document.removeEventListener?.('mousemove', this.onMouseMove)
  }
}
