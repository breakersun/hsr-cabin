/**
 * 射线拾取交互：注册 mesh（含 InstancedMesh 的 instanceId）→ 处理器。
 * 移动端点击做 5 射线扩样（命中判定放宽）；交互距离 ≤ 3.2m。
 */

import { Object3D, Raycaster, Vector2 } from 'three'
import type { PerspectiveCamera } from 'three'

export interface PickHandler {
  /** 该物件的可读名称（提示条用） */
  label(instanceId?: number): string
  /** 交互动作；返回 toast 文案（可选） */
  onInteract(instanceId?: number): string | void
  /** 高亮开关（instanceId 用于 InstancedMesh） */
  setHighlight?(instanceId: number | undefined, on: boolean): void
}

const MAX_DIST = 3.6
/** 移动端拾取热区下限：两轴各 ≥48 CSS 像素（触控可用性）。 */
const TAP_MIN_PX = 48

/** 检查节点及其全部祖先均处于 visible=true（防止被分块裁剪隐藏的车厢或关门态卫生间内部拦截射线）。 */
export function isAncestryVisible(obj: Object3D): boolean {
  let cur: Object3D | null = obj
  while (cur) {
    if (!cur.visible) return false
    cur = cur.parent
  }
  return true
}

/** 把 48px 热区换算为 NDC 扩样半径（纯函数，vitest 覆盖）。
 *  NDC 每轴满跨度 2 对应画布对应轴的 CSS 尺寸，故 48px → 48*2/len。
 *  固定 0.03 NDC 在 390×844 竖屏上仅 ~12px，远低于触控热区下限；
 *  按画布实际尺寸换算后两轴均 ≥48px。 */
export function tapSpreadNdc(cssW: number, cssH: number): { x: number; y: number } {
  return { x: (TAP_MIN_PX * 2) / Math.max(1, cssW), y: (TAP_MIN_PX * 2) / Math.max(1, cssH) }
}

export class Picker {
  private raycaster = new Raycaster()
  private ndc = new Vector2()
  private meshes: Object3D[] = []
  private handlers = new Map<Object3D, PickHandler>()
  private lastHover: { mesh: Object3D; instanceId: number | undefined } | null = null
  private hoverEnabled = false

  constructor(private camera: PerspectiveCamera, private canvas: HTMLCanvasElement) {
    this.raycaster.far = MAX_DIST + 0.6
  }

  /** 桌面鼠标悬停提示开关（移动端无 hover）。 */
  setHoverEnabled(on: boolean): void {
    this.hoverEnabled = on
    if (!on) this.clearHover()
  }

  register(mesh: Object3D, handler: PickHandler): void {
    this.meshes.push(mesh)
    this.handlers.set(mesh, handler)
  }

  private toNdc(clientX: number, clientY: number): Vector2 {
    const rect = this.canvas.getBoundingClientRect()
    this.ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    )
    return this.ndc
  }

  /** 单次射线检测。 */
  private cast(x: number, y: number): { mesh: Object3D; instanceId: number | undefined } | null {
    this.ndc.set(x, y)
    this.raycaster.setFromCamera(this.ndc, this.camera)
    const hits = this.raycaster.intersectObjects(this.meshes, false)
    for (const h of hits) {
      if (h.distance > MAX_DIST) break
      if (!isAncestryVisible(h.object)) continue
      const handler = this.handlers.get(h.object)
      if (!handler) continue
      return { mesh: h.object, instanceId: h.instanceId }
    }
    return null
  }

  /** 交互（点击/E/准星）：命中返回 handler 结果。
   *  spread=true（移动端）按画布尺寸换算 ≥48px 热区做 5 射线扩样。 */
  interactAt(clientX: number, clientY: number, spread: boolean): { label: string; toast: string } | null {
    const base = this.toNdc(clientX, clientY)
    const targets: Vector2[] = [base.clone()]
    if (spread) {
      const rect = this.canvas.getBoundingClientRect()
      const sp = tapSpreadNdc(rect.width, rect.height)
      for (const [ox, oy] of [
        [sp.x, 0],
        [-sp.x, 0],
        [0, sp.y],
        [0, -sp.y],
      ]) {
        targets.push(base.clone().add(new Vector2(ox, oy)))
      }
    }
    for (const t of targets) {
      const hit = this.cast(t.x, t.y)
      if (hit) {
        const handler = this.handlers.get(hit.mesh)
        if (!handler) continue
        const toast = handler.onInteract(hit.instanceId) ?? ''
        return { label: handler.label(hit.instanceId), toast }
      }
    }
    return null
  }

  /** 准星中心交互（桌面 pointer lock 点击 / E 键）。 */
  interactCenter(): { label: string; toast: string } | null {
    const rect = this.canvas.getBoundingClientRect()
    return this.interactAt(rect.left + this.canvas.clientWidth / 2, rect.top + this.canvas.clientHeight / 2, false)
  }

  /** 悬停检测（桌面 pointer lock，节流调用）：准星中心射线。 */
  hover(): string | null {
    if (!this.hoverEnabled) return null
    return this.hoverNdc(0, 0)
  }

  /** 沙盒非锁定桌面模式下的光标坐标悬停检测（节流调用）。 */
  hoverAt(clientX: number, clientY: number): string | null {
    if (!this.hoverEnabled) return null
    const p = this.toNdc(clientX, clientY)
    return this.hoverNdc(p.x, p.y)
  }

  private hoverNdc(nx: number, ny: number): string | null {
    const hit = this.cast(nx, ny)
    if (!hit) {
      this.clearHover()
      return null
    }
    if (
      !this.lastHover ||
      this.lastHover.mesh !== hit.mesh ||
      this.lastHover.instanceId !== hit.instanceId
    ) {
      this.clearHover()
      const handler = this.handlers.get(hit.mesh)
      handler?.setHighlight?.(hit.instanceId, true)
      this.lastHover = hit
    }
    return this.handlers.get(hit.mesh)?.label(hit.instanceId) ?? null
  }

  private clearHover(): void {
    if (this.lastHover) {
      const handler = this.handlers.get(this.lastHover.mesh)
      handler?.setHighlight?.(this.lastHover.instanceId, false)
      this.lastHover = null
    }
  }
}
