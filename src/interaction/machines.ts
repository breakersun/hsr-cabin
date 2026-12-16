/**
 * 可交互物件状态机（纯逻辑，vitest 覆盖）。
 * 场景层根据各机器的 openness/progress 驱动实例矩阵与材质。
 */

/** ---------- 通过台感应滑门 ---------- */
export type DoorState = 'closed' | 'opening' | 'open' | 'closing'

export class DoorMachine {
  state: DoorState = 'closed'
  /** 0 关 → 1 开，用于滑门面板插值 */
  openness = 0
  private holdTimer = 0
  /** 感应区域内有人（保持开门） */
  sensor = false
  /** 门框处有人（防夹：不允许关门 / 关门中要重新打开） */
  blocked = false

  constructor(
    public moveTime = 0.8,
    public holdTime = 2.5,
  ) {}

  requestOpen(): void {
    if (this.state === 'closed' || this.state === 'closing') this.state = 'opening'
  }

  requestClose(): void {
    if (this.state === 'open' || this.state === 'opening') this.state = 'closing'
  }

  update(dt: number): void {
    switch (this.state) {
      case 'opening':
        this.openness = Math.min(1, this.openness + dt / this.moveTime)
        if (this.openness >= 1) {
          this.state = 'open'
          this.holdTimer = this.holdTime
        }
        break
      case 'open':
        this.holdTimer -= dt
        // 感应无人 + 保持时间到 + 门框无人 → 自动关闭
        if (!this.sensor && this.holdTimer <= 0 && !this.blocked) this.state = 'closing'
        break
      case 'closing':
        // 防夹：门框有人立即重新打开
        if (this.blocked) {
          this.state = 'opening'
          break
        }
        this.openness = Math.max(0, this.openness - dt / this.moveTime)
        if (this.openness <= 0) this.state = 'closed'
        break
      case 'closed':
        break
    }
  }

  /** 通行判定：门足够开才可穿过（碰撞体据此移除）。 */
  get isPassable(): boolean {
    return this.openness > 0.85
  }

  /** 点击门面板：开 ⇄ 关。 */
  toggle(): void {
    if (this.state === 'closed') this.requestOpen()
    else this.requestClose()
  }
}

/** ---------- 椅背小桌板 ---------- */
export type TrayState = 'stowed' | 'deploying' | 'deployed' | 'retracting'

export class TrayMachine {
  state: TrayState = 'stowed'
  /** 0 收起贴背 → 1 展开水平 */
  openness = 0

  constructor(public moveTime = 0.45) {}

  toggle(): void {
    if (this.state === 'stowed') this.state = 'deploying'
    else if (this.state === 'deployed') this.state = 'retracting'
    // 动画中忽略连击
  }

  update(dt: number): void {
    switch (this.state) {
      case 'deploying':
        this.openness = Math.min(1, this.openness + dt / this.moveTime)
        if (this.openness >= 1) this.state = 'deployed'
        break
      case 'retracting':
        this.openness = Math.max(0, this.openness - dt / this.moveTime)
        if (this.openness <= 0) this.state = 'stowed'
        break
      default:
        break
    }
  }
}

/** ---------- 二等座靠背（两档倾角插值） ---------- */
export type BackrestState = 'upright' | 'reclining' | 'reclined' | 'rising'

export class BackrestMachine {
  state: BackrestState = 'upright'
  /** 0 直立档 → 1 后仰档 */
  progress = 0

  constructor(
    public moveTime = 0.9,
    public uprightDeg = 8,
    public reclinedDeg = 28,
  ) {}

  toggle(): void {
    if (this.state === 'upright') this.state = 'reclining'
    else if (this.state === 'reclined') this.state = 'rising'
  }

  update(dt: number): void {
    switch (this.state) {
      case 'reclining':
        this.progress = Math.min(1, this.progress + dt / this.moveTime)
        if (this.progress >= 1) this.state = 'reclined'
        break
      case 'rising':
        this.progress = Math.max(0, this.progress - dt / this.moveTime)
        if (this.progress <= 0) this.state = 'upright'
        break
      default:
        break
    }
  }

  /** 当前倾角（度）。 */
  get angleDeg(): number {
    return this.uprightDeg + (this.reclinedDeg - this.uprightDeg) * this.progress
  }
}

/** ---------- 开水机（热水机） ---------- */
export type BoilerState = 'idle' | 'dispensing' | 'full'

export class BoilerMachine {
  state: BoilerState = 'idle'
  /** 出水进度 0..1（水位/蒸汽动画驱动） */
  progress = 0

  constructor(public dispenseTime = 2.4) {}

  /** 点击：空闲→开始出水；满杯→取走水杯回到空闲；出水中忽略。 */
  press(): boolean {
    if (this.state === 'idle') {
      this.state = 'dispensing'
      this.progress = 0
      return true
    }
    if (this.state === 'full') {
      this.state = 'idle'
      this.progress = 0
      return true
    }
    return false
  }

  update(dt: number): void {
    if (this.state === 'dispensing') {
      this.progress += dt / this.dispenseTime
      if (this.progress >= 1) {
        this.progress = 1
        this.state = 'full'
      }
    }
  }

  get isSteamVisible(): boolean {
    return this.state === 'dispensing'
  }
}

/** ---------- 窗帘（下拉式）---------- */
export type CurtainState = 'up' | 'lowering' | 'down' | 'rising'

export class CurtainMachine {
  state: CurtainState = 'up'
  /** 0 收起 → 1 完全拉下 */
  amount = 0

  constructor(public moveTime = 0.7) {}

  toggle(): void {
    if (this.state === 'up') this.state = 'lowering'
    else if (this.state === 'down') this.state = 'rising'
  }

  update(dt: number): void {
    switch (this.state) {
      case 'lowering':
        this.amount = Math.min(1, this.amount + dt / this.moveTime)
        if (this.amount >= 1) this.state = 'down'
        break
      case 'rising':
        this.amount = Math.max(0, this.amount - dt / this.moveTime)
        if (this.amount <= 0) this.state = 'up'
        break
      default:
        break
    }
  }
}

/** ---------- 商务座三档电动座椅（坐姿 0 → 半躺 0.5 → 全平 1.0）---------- */
export type BusinessSeatStage = 0 | 1 | 2

export class BusinessSeatMachine {
  stage: BusinessSeatStage = 0
  /** 0 = 坐姿，0.5 = 半躺，1 = 180° 全平 */
  progress = 0
  private target = 0

  constructor(public moveTime = 1.1) {}

  /** 点击循环切换：坐姿 → 半躺 → 全平 → 坐姿 */
  cycle(): BusinessSeatStage {
    this.stage = ((this.stage + 1) % 3) as BusinessSeatStage
    this.target = this.stage * 0.5
    return this.stage
  }

  get stageLabel(): string {
    return this.stage === 0 ? '坐姿' : this.stage === 1 ? '半躺' : '全平卧姿'
  }

  get isMoving(): boolean {
    return Math.abs(this.target - this.progress) > 1e-4
  }

  update(dt: number): boolean {
    if (!this.isMoving) return false
    const step = dt / this.moveTime
    if (this.progress < this.target) this.progress = Math.min(this.target, this.progress + step)
    else this.progress = Math.max(this.target, this.progress - step)
    return true
  }
}

/** ---------- 行李架放/取行李箱状态机 ---------- */
export type LuggageSlotState = 'empty' | 'stowing' | 'stowed' | 'retrieving'

export class LuggageSlotMachine {
  state: LuggageSlotState = 'empty'
  /** 0 = 未放（或手中），1 = 稳妥安放于行李架 */
  progress = 0

  constructor(public moveTime = 0.75) {}

  toggle(): boolean {
    if (this.state === 'empty') {
      this.state = 'stowing'
      return true
    }
    if (this.state === 'stowed') {
      this.state = 'retrieving'
      return true
    }
    return false
  }

  update(dt: number): boolean {
    if (this.state === 'stowing') {
      this.progress = Math.min(1, this.progress + dt / this.moveTime)
      if (this.progress >= 1) this.state = 'stowed'
      return true
    }
    if (this.state === 'retrieving') {
      this.progress = Math.max(0, this.progress - dt / this.moveTime)
      if (this.progress <= 0) this.state = 'empty'
      return true
    }
    return false
  }
}

/** ---------- 二等座整排 180° 旋转状态机 ---------- */
export class SeatRowRotationMachine {
  /** false = 朝前（0°），true = 朝后（180°，四人面对面模式） */
  reversed = false
  /** 0..1 对应 0°..180° */
  progress = 0

  constructor(public moveTime = 0.85) {}

  toggle(): boolean {
    this.reversed = !this.reversed
    return this.reversed
  }

  get isMoving(): boolean {
    const target = this.reversed ? 1 : 0
    return Math.abs(target - this.progress) > 1e-4
  }

  update(dt: number): boolean {
    if (!this.isMoving) return false
    const target = this.reversed ? 1 : 0
    const step = dt / this.moveTime
    if (this.progress < target) this.progress = Math.min(target, this.progress + step)
    else this.progress = Math.max(target, this.progress - step)
    return true
  }

  /** 当前旋转弧度（带 smoothstep 缓动） */
  get angleRad(): number {
    const t = this.progress
    const s = t * t * (3 - 2 * t)
    return s * Math.PI
  }
}

/** ---------- 可进入卫生间门与反锁占用状态机 ---------- */
export class WcDoorMachine {
  open = false
  locked = false
  /** 0 关 → 1 开 */
  openness = 0

  constructor(public moveTime = 0.55) {}

  toggleDoor(): boolean {
    if (this.locked && !this.open) this.locked = false
    this.open = !this.open
    return this.open
  }

  /**
   * 卫生间内部电子门控/反锁开关：
   * - 未反锁时点击：自动关门并上锁（open = false, locked = true）
   * - 已反锁时点击：自动解锁并滑开门扇（locked = false, open = true），一步即可走出包间
   */
  toggleLock(): boolean {
    if (!this.locked) {
      this.open = false
      this.locked = true
      return true
    }
    this.locked = false
    this.open = true
    return false
  }

  get isPassable(): boolean {
    return this.openness > 0.72
  }

  get isInteriorVisible(): boolean {
    return this.openness > 0.02 || this.locked
  }

  /** 只要玩家身处卫生间内/门口、门未完全闭合或处于反锁状态，卫生间内部设施与开关绝不裁剪隐藏。 */
  shouldRenderInterior(playerInsideOrNear = false): boolean {
    return playerInsideOrNear || this.isInteriorVisible
  }

  update(dt: number): boolean {
    const target = this.open ? 1 : 0
    if (Math.abs(target - this.openness) <= 1e-4) {
      this.openness = target
      return false
    }
    const step = dt / this.moveTime
    if (this.openness < target) this.openness = Math.min(target, this.openness + step)
    else this.openness = Math.max(target, this.openness - step)
    if (Math.abs(target - this.openness) <= 1e-4) this.openness = target
    return true
  }
}

