import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DesktopControls } from '../src/controls/desktop'

/**
 * IME 吞键取证钩子（真机反馈 #5「按键不响应」）：headless 实测 IME 组合事件
 * （e.key='Process'/kc229）下移动输入恒为 0——这是输入层唯一已证实的吞键机制。
 * 钩子必须：229/组合事件触发恰好一次（去重），常规按键永不触发。
 */

const keydownHandlers: ((e: Partial<KeyboardEvent>) => void)[] = []
const keyupHandlers: ((e: Partial<KeyboardEvent>) => void)[] = []
const canvas = { addEventListener(): void {} } as unknown as HTMLCanvasElement

const makeControls = (): DesktopControls =>
  new DesktopControls(canvas, {
    onLook() {}, onInteract() {}, onToggleFly() {}, onToggleDayNight() {}, onMenu() {}, onActivity() {},
  })

beforeEach(() => {
  keydownHandlers.length = 0
  keyupHandlers.length = 0
  const g = globalThis as unknown as Record<string, unknown>
  g.window = {
    addEventListener(type: string, cb: (e: unknown) => void) {
      if (type === 'keydown') keydownHandlers.push(cb)
      if (type === 'keyup') keyupHandlers.push(cb)
    },
  }
  g.document = { addEventListener(): void {}, removeEventListener(): void {} }
})

afterEach(() => {
  const g = globalThis as unknown as Record<string, unknown>
  delete g.window
  delete g.document
})

const press = (e: Partial<KeyboardEvent>): void => {
  for (const cb of keydownHandlers) cb({ key: '', preventDefault(): void {}, ...e })
}

const release = (e: Partial<KeyboardEvent>): void => {
  for (const cb of keyupHandlers) cb({ key: '', ...e })
}

describe('IME 组合键取证钩子（真机反馈 #5）', () => {
  it('kc229 / isComposing 事件 → onImeKey 恰好触发一次（重复组合不重复报）', () => {
    const dc = makeControls()
    let fired = 0
    dc.onImeKey = () => { fired++ }
    press({ key: 'Process', keyCode: 229 })
    expect(fired).toBe(1)
    press({ key: 'Process', keyCode: 229, isComposing: true }) // 后续组合键：去重
    press({ key: 'd', isComposing: true }) // 组合中的真实键值：同属组合，仍去重
    expect(fired).toBe(1)
  })

  it('常规按键（WASD/功能键）永不触发钩子', () => {
    const dc = makeControls()
    let fired = 0
    dc.onImeKey = () => { fired++ }
    for (const k of ['w', 'a', 's', 'd', 'shift', 'e', 'f', 'n', 'escape']) press({ key: k })
    expect(fired).toBe(0)
    // IME 事件之后常规键继续可用（keys 集合不受组合事件污染）
    press({ key: 'w' })
    expect(fired).toBe(0)
  })
})

describe('单击即产生移动输入（真机反馈 #5 契约：首次 keydown 必须立即驱动 input()）', () => {
  type Case = [key: string, field: 'forward' | 'strafe', sign: number]
  const cases: Case[] = [
    ['w', 'forward', 1],
    ['s', 'forward', -1],
    ['a', 'strafe', -1],
    ['d', 'strafe', 1],
    ['ArrowUp', 'forward', 1],
    ['ArrowDown', 'forward', -1],
    ['ArrowLeft', 'strafe', -1],
    ['ArrowRight', 'strafe', 1],
  ]
  it.each(cases)('单次 keydown %s → input().%s 立即非零且阻止默认滚动（无首击吞没）', (k, field, sign) => {
    const dc = makeControls()
    let prevented = false
    press({
      key: k,
      preventDefault() {
        prevented = true
      },
    }) // 仅一次 keydown——「单击即动」
    expect(prevented).toBe(true)
    expect(dc.input()[field]).toBe(sign)
    release({ key: k })
    expect(dc.input()[field]).toBe(0)
  })

  it('方向键兼容 e.code 与旧版 Up/Down/Left/Right 键值，且与 WASD 同按不叠加超速', () => {
    const dc = makeControls()
    press({ key: '', code: 'ArrowUp' })
    expect(dc.input().forward).toBe(1)
    press({ key: 'w' })
    expect(dc.input().forward).toBe(1)
    release({ key: '', code: 'ArrowUp' })
    expect(dc.input().forward).toBe(1)
    release({ key: 'w' })
    expect(dc.input().forward).toBe(0)

    press({ key: 'Right' })
    expect(dc.input().strafe).toBe(1)
    release({ key: 'Right' })
    expect(dc.input().strafe).toBe(0)
  })

  it('窗口失焦（blur）自动清空按键状态防止方向键/WASD 卡键', () => {
    const blurHandlers: (() => void)[] = []
    const g = globalThis as unknown as Record<string, unknown>
    const prevWin = g.window as { addEventListener(type: string, cb: (e: unknown) => void): void }
    g.window = {
      addEventListener(type: string, cb: (e: unknown) => void) {
        if (type === 'blur') blurHandlers.push(cb as () => void)
        else prevWin.addEventListener(type, cb)
      },
    }
    const dc = makeControls()
    press({ key: 'ArrowUp' })
    expect(dc.input().forward).toBe(1)
    for (const cb of blurHandlers) cb()
    expect(dc.input().forward).toBe(0)
  })

  it('首次 keydown 即令控件 active（未激活状态不吞首击）', () => {
    const dc = makeControls()
    expect(dc.active).toBe(false)
    press({ key: 'd' })
    expect(dc.active).toBe(true)
    expect(dc.input().strafe).toBe(1)
  })
})

describe('沙盒 iframe 禁用 Pointer Lock 优雅降级（无红框报错 + 鼠标拖拽视角 + 光标直点）', () => {
  it('requestPointerLock 返回 rejected Promise 或同步抛错时均被安全拦截，并回退到 onInteractAt', async () => {
    const canvasListeners = new Map<string, (e: Partial<MouseEvent>) => void>()
    const docListeners = new Map<string, (e: Partial<MouseEvent>) => void>()
    const winListeners = new Map<string, (e: Partial<MouseEvent>) => void>()
    const g = globalThis as unknown as Record<string, unknown>
    g.window = {
      addEventListener(type: string, cb: (e: Partial<MouseEvent>) => void) {
        winListeners.set(type, cb)
      },
      removeEventListener(): void {},
    }
    g.document = {
      addEventListener(type: string, cb: (e: Partial<MouseEvent>) => void) {
        docListeners.set(type, cb)
      },
      removeEventListener(): void {},
    }

    const mockCanvas = {
      addEventListener(type: string, cb: (e: Partial<MouseEvent>) => void) {
        canvasListeners.set(type, cb)
      },
      removeEventListener(): void {},
      requestPointerLock: () =>
        Promise.reject(
          new Error(
            "Failed to execute 'requestPointerLock' on 'Element': Blocked pointer lock on an element because the element's frame is sandboxed",
          ),
        ),
    } as unknown as HTMLCanvasElement

    let blockedCount = 0
    const clicks: [number, number][] = []
    const looks: [number, number][] = []
    const dc = new DesktopControls(mockCanvas, {
      onLook: (dx, dy) => looks.push([dx, dy]),
      onInteract() {},
      onInteractAt: (x, y) => clicks.push([x, y]),
      onPointerLockBlocked: () => {
        blockedCount++
      },
      onToggleFly() {},
      onToggleDayNight() {},
      onMenu() {},
      onActivity() {},
    })

    // 1) 首次点击：沙盒拒绝 pointer lock → Promise rejection 被内部吞掉，自动进入沙盒光标模式并触发该点交互
    canvasListeners.get('click')?.({ clientX: 320, clientY: 240 })
    await Promise.resolve()
    expect(dc.pointerLockBlocked).toBe(true)
    expect(blockedCount).toBe(1)
    expect(clicks).toEqual([[320, 240]])

    // 2) 沙盒模式下按住左键拖拽 >= 5px → 驱动 onLook 转视角，且松开后的尾随 click 不误触交互
    canvasListeners.get('mousedown')?.({ button: 0, clientX: 400, clientY: 300 })
    docListeners.get('mousemove')?.({ clientX: 425, clientY: 290 })
    winListeners.get('mouseup')?.({})
    canvasListeners.get('click')?.({ clientX: 425, clientY: 290 })
    expect(looks).toEqual([[25, -10]])
    expect(clicks).toHaveLength(1) // 拖拽收尾 click 被抑制

    // 3) 沙盒模式下原地单击 → 直接按光标坐标触发交互，不再调 requestPointerLock
    canvasListeners.get('mousedown')?.({ button: 0, clientX: 510, clientY: 360 })
    winListeners.get('mouseup')?.({})
    canvasListeners.get('click')?.({ clientX: 510, clientY: 360 })
    expect(clicks).toEqual([
      [320, 240],
      [510, 360],
    ])
    expect(blockedCount).toBe(1)
    dc.dispose()
  })
})
