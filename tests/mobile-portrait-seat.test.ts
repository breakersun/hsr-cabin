import { afterEach, describe, expect, it, vi } from 'vitest'
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, PerspectiveCamera } from 'three'
import { canUsePointerLock, DesktopControls, safeRequestPointerLock } from '../src/controls/desktop'
import { Player } from '../src/controls/player'
import { TouchControls } from '../src/controls/touch'
import { computePortraitAwareFov } from '../src/engine'
import { isAncestryVisible, Picker } from '../src/interaction/pick'
import { capsuleHitsAabb, CollisionWorld, makeAabb } from '../src/physics/collision'
import { JUMP_POINTS } from '../src/ui/hud'
import { BUSINESS_AISLE_X, BusinessCar } from '../src/world/consist'
import type { MaterialLibrary } from '../src/world/materials'

function makeStubMaterials(): MaterialLibrary {
  const m = () => new MeshBasicMaterial()
  return {
    floor: m(),
    wallLower: m(),
    wallUpper: m(),
    pillar: m(),
    ceiling: m(),
    darkPanel: m(),
    metal: m(),
    wood: m(),
    safetyRed: m(),
    livery: m(),
    glass: m(),
    stripOn: m(),
    stripDim: m(),
    seatFabric: m(),
    seatFrame: m(),
    headrest: m(),
    tray: m(),
    armrest: m(),
    curtain: m(),
    porcelain: m(),
    contactShadow: m(),
    dispose() {},
  } as unknown as MaterialLibrary
}

describe('移动端竖屏 04车商务座入座/交互/起身/行走全链路回归', () => {
  const fullShell = makeAabb(0, 1.15, 2.25, 1.6, 1.75, 36.7)

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('04车商务座全 15 席（A/C/F 列）：入座后无论按钮起身还是单手推摇杆起身，均落于畅通过道且可自由走遍全车', () => {
    const biz = new BusinessCar(makeStubMaterials())
    const world = new CollisionWorld()
    for (const c of biz.chunk.colliders) world.addStatic(c)

    expect(biz.seats).toHaveLength(15)

    for (const s of biz.seats) {
      const p = new Player(fullShell)
      p.sitInSeat({
        index: 1000 + s.index,
        label: s.label,
        x: s.x,
        z: s.z,
        windowSide: s.windowSide,
        aisleX: BUSINESS_AISLE_X,
      })
      for (let i = 0; i < 30; i++) p.updateSeatTransition(1 / 30, 0)
      expect(p.seated?.label).toBe(s.label)

      // 方式 1：点击 .stand-pill / 座 按钮直接 standUp()
      expect(p.standUp()).toBe(true)
      for (let i = 0; i < 40; i++) p.updateSeatTransition(1 / 30, 0)
      expect(p.seated).toBeNull()
      expect(p.x).toBeCloseTo(BUSINESS_AISLE_X, 3)

      // 起身落点胶囊（r=0.30）与车内任何座椅/侧墙碰撞体均零穿插
      for (const box of world.active()) {
        expect(capsuleHitsAabb(p.x, p.z, 0, p.height, p.radius, box)).toBe(false)
      }

      // 起身后向前行走 2.0s 必须畅通无阻（绝不卡死在右双连座碰撞体上）
      const startZ = p.z
      p.yaw = Math.PI // 朝 +Z
      for (let i = 0; i < 60; i++) {
        p.move({ forward: 1, strafe: 0, run: false }, 1 / 30, world)
      }
      expect(p.z - startZ).toBeGreaterThan(2.2)
    }

    // 方式 2：入座后单次按住虚拟摇杆前推（不松手连续推 1.2s）→ 自动起身并直接向前走出 >1.0m
    const s2a = biz.seats[3]! // 商务2排A座
    const pJoy = new Player(fullShell)
    pJoy.sitInSeat({
      index: 1000 + s2a.index,
      label: s2a.label,
      x: s2a.x,
      z: s2a.z,
      windowSide: s2a.windowSide,
      aisleX: BUSINESS_AISLE_X,
    })
    for (let i = 0; i < 25; i++) pJoy.updateSeatTransition(1 / 30, 0)
    pJoy.yaw = Math.PI
    for (let i = 0; i < 36; i++) {
      pJoy.move({ forward: 0.9, strafe: 0, run: false }, 1 / 30, world)
      pJoy.updateSeatTransition(1 / 30, 0)
    }
    expect(pJoy.seated).toBeNull()
    expect(pJoy.z - s2a.z).toBeGreaterThan(1.0)
    biz.dispose()
  })

  it('跨车厢行走与快捷跳转：沿风挡中线 x=0 直行进入 04车及菜单「商务座」跳转点均零碰撞阻挡', () => {
    const biz = new BusinessCar(makeStubMaterials())
    const world = new CollisionWorld()
    for (const c of biz.chunk.colliders) world.addStatic(c)

    // 从 05→04 风挡中心 (x=0, z=12.0) 朝车头直行穿过整节商务座至 z=33.0
    const p = new Player(fullShell)
    p.teleport(0, 12.0, Math.PI)
    for (let i = 0; i < 200; i++) {
      p.move({ forward: 1, strafe: 0, run: true }, 1 / 20, world)
    }
    expect(p.z).toBeGreaterThan(32.5)

    // 菜单「商务座」跳转点位于畅通过道内
    const bizJump = JUMP_POINTS.find((j) => j.id === 'business')!
    expect(bizJump).toBeDefined()
    for (const box of world.active()) {
      expect(capsuleHitsAabb(bizJump.x, bizJump.z, 0, p.height, p.radius, box)).toBe(false)
    }

    // 从 05车座位直接换坐到 04车座位时，起身过道落点同步刷新为 04车过道
    p.sitInSeat({ index: 29, label: '6排F座', x: 1.37, z: 3.35, windowSide: 1, aisleX: 0.14 })
    const s3f = biz.seats[8]!
    p.sitInSeat({
      index: 1000 + s3f.index,
      label: s3f.label,
      x: s3f.x,
      z: s3f.z,
      windowSide: s3f.windowSide,
      aisleX: BUSINESS_AISLE_X,
    })
    p.standUp()
    for (let i = 0; i < 40; i++) p.updateSeatTransition(1 / 30, 0)
    expect(p.x).toBeCloseTo(BUSINESS_AISLE_X, 3)
    expect(p.z).toBeCloseTo(s3f.z, 3)
    biz.dispose()
  })

  it('移动端触控 + 浏览器合成鼠标 click 防连发：点击入座与再次点击起身各只触发一次，绝不二次重坐锁死', async () => {
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => now)

    const winListeners = new Map<string, ((e: unknown) => void)[]>()
    const docListeners = new Map<string, ((e: unknown) => void)[]>()
    const canvasListeners = new Map<string, ((e: unknown) => void)[]>()
    const add = (map: Map<string, ((e: unknown) => void)[]>, type: string, fn: (e: unknown) => void) => {
      const list = map.get(type) ?? []
      list.push(fn)
      map.set(type, list)
    }
    const emit = (map: Map<string, ((e: unknown) => void)[]>, type: string, ev: unknown) => {
      for (const fn of map.get(type) ?? []) fn(ev)
    }

    vi.stubGlobal('window', {
      addEventListener: (t: string, fn: (e: unknown) => void) => add(winListeners, t, fn),
      removeEventListener: () => {},
    })
    vi.stubGlobal('document', {
      documentElement: {},
      visibilityState: 'visible',
      hasFocus: () => true,
      addEventListener: (t: string, fn: (e: unknown) => void) => add(docListeners, t, fn),
      removeEventListener: () => {},
    })
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '0' }))

    const canvas = {
      clientWidth: 390,
      clientHeight: 844,
      addEventListener: (t: string, fn: (e: unknown) => void) => add(canvasListeners, t, fn),
      removeEventListener: () => {},
      requestPointerLock: () => Promise.reject(new Error('not supported on mobile')),
    } as unknown as HTMLCanvasElement
    const joyEl = {
      classList: { add: vi.fn(), remove: vi.fn() },
      style: {} as Record<string, string>,
      offsetWidth: 108,
    } as unknown as HTMLElement
    const knobEl = { style: {} as Record<string, string> } as unknown as HTMLElement

    const p = new Player(fullShell)
    let interactCount = 0
    const toggleSit = () => {
      interactCount++
      if (p.seated) p.standUp()
      else p.sitInSeat({ index: 1003, label: '商务2排A座', x: -1.23, z: 19.2, windowSide: -1, aisleX: BUSINESS_AISLE_X })
    }

    const tc = new TouchControls(canvas, joyEl, knobEl, {
      onMove() {},
      onLook() {},
      onTap: () => toggleSit(),
      onActivity() {},
    })
    const dc = new DesktopControls(canvas, {
      onLook() {},
      onInteract: () => toggleSit(),
      onInteractAt: () => toggleSit(),
      onToggleFly() {},
      onToggleDayNight() {},
      onMenu() {},
      onActivity() {},
    })

    const simulateMobileTap = (pointerId: number, x: number, y: number) => {
      const downEv = { pointerType: 'touch', pointerId, clientX: x, clientY: y }
      emit(canvasListeners, 'pointerdown', downEv)
      emit(winListeners, 'pointerdown', downEv)
      now += 40
      const upEv = { pointerType: 'touch', pointerId, clientX: x, clientY: y }
      emit(canvasListeners, 'pointerup', upEv)
      emit(winListeners, 'pointerup', upEv)
      // 移动端浏览器紧随触摸派发的合成鼠标事件序列
      now += 12
      emit(canvasListeners, 'mousedown', { button: 0, clientX: x, clientY: y })
      emit(winListeners, 'mouseup', { button: 0, clientX: x, clientY: y })
      emit(canvasListeners, 'click', { button: 0, clientX: x, clientY: y })
    }

    // 第 1 次点击坐垫：精准入座 1 次，DesktopControls 不抢戏、不开启沙盒模式
    simulateMobileTap(1, 220, 420)
    await Promise.resolve()
    expect(interactCount).toBe(1)
    expect(p.seated?.label).toBe('商务2排A座')
    expect(dc.active).toBe(false)
    expect(dc.pointerLockBlocked).toBe(false)

    // 第 2 次点击坐垫（间隔 > 300ms）：精准起身，绝不被尾随合成 click 立刻重新按回座位！
    now += 450
    simulateMobileTap(2, 220, 420)
    await Promise.resolve()
    expect(interactCount).toBe(2)
    expect(p.seated).toBeNull()

    tc.dispose()
    dc.dispose()
  })

  it('竖屏离画布抬指（手指滑到 .stand-pill 等 HUD 上松开）与窗口失焦时 TouchRouter 槽位自愈不泄漏', () => {
    const winListeners = new Map<string, ((e: unknown) => void)[]>()
    const canvasListeners = new Map<string, ((e: unknown) => void)[]>()
    const add = (map: Map<string, ((e: unknown) => void)[]>, type: string, fn: (e: unknown) => void) => {
      const list = map.get(type) ?? []
      list.push(fn)
      map.set(type, list)
    }
    const emit = (map: Map<string, ((e: unknown) => void)[]>, type: string, ev: unknown) => {
      for (const fn of map.get(type) ?? []) fn(ev)
    }

    vi.stubGlobal('window', {
      addEventListener: (t: string, fn: (e: unknown) => void) => add(winListeners, t, fn),
      removeEventListener: () => {},
    })
    vi.stubGlobal('document', {
      documentElement: {},
      visibilityState: 'visible',
      addEventListener: () => {},
      removeEventListener: () => {},
    })
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '0' }))

    const canvas = {
      clientWidth: 390,
      clientHeight: 844,
      addEventListener: (t: string, fn: (e: unknown) => void) => add(canvasListeners, t, fn),
      removeEventListener: () => {},
      setPointerCapture: () => {
        throw new Error('InvalidStateError')
      },
    } as unknown as HTMLCanvasElement
    const joyEl = {
      classList: { add: vi.fn(), remove: vi.fn() },
      style: {} as Record<string, string>,
      offsetWidth: 108,
    } as unknown as HTMLElement
    const knobEl = { style: {} as Record<string, string> } as unknown as HTMLElement
    const onMove = vi.fn()
    const onLook = vi.fn()

    const tc = new TouchControls(canvas, joyEl, knobEl, {
      onMove,
      onLook,
      onTap() {},
      onActivity() {},
    })

    // 1) 在左下摇杆区按下（setPointerCapture 抛错未捕获），手指滑到 HUD 按钮上松开 → pointerup 只到达 window 而未到达 canvas
    emit(canvasListeners, 'pointerdown', { pointerType: 'touch', pointerId: 10, clientX: 80, clientY: 780 })
    emit(winListeners, 'pointermove', { pointerType: 'touch', pointerId: 10, clientX: 80, clientY: 726 })
    expect(onMove).toHaveBeenLastCalledWith(0, 1)
    emit(winListeners, 'pointerup', { pointerType: 'touch', pointerId: 10, clientX: 160, clientY: 670 })
    expect(onMove).toHaveBeenLastCalledWith(0, 0)

    // 2) 再次在左下摇杆区按下：move 槽已正常归还，必须仍驱动 onMove（而非因槽泄漏降级成 onLook！）
    emit(canvasListeners, 'pointerdown', { pointerType: 'touch', pointerId: 11, clientX: 90, clientY: 770 })
    emit(canvasListeners, 'pointermove', { pointerType: 'touch', pointerId: 11, clientX: 90, clientY: 716 })
    expect(onMove).toHaveBeenLastCalledWith(0, 1)
    expect(onLook).not.toHaveBeenCalled()

    // 3) 窗口意外 blur 失焦 → 自动归零摇杆并释放全部槽位
    emit(winListeners, 'blur', {})
    expect(onMove).toHaveBeenLastCalledWith(0, 0)

    tc.dispose()
  })

  it('Picker 忽略被分块裁剪隐藏（ancestor.visible=false）的网格，且竖屏自适应放宽纵向 FOV', () => {
    const cam = new PerspectiveCamera(computePortraitAwareFov(390 / 844), 390 / 844, 0.05, 100)
    expect(cam.fov).toBeGreaterThan(80)
    expect(cam.fov).toBeLessThanOrEqual(88)
    expect(computePortraitAwareFov(1280 / 800)).toBe(70)

    cam.position.set(0, 1.5, 0)
    cam.lookAt(0, 1.5, -2)
    cam.updateMatrixWorld(true)
    cam.updateProjectionMatrix()

    const hiddenGroup = new Group()
    hiddenGroup.visible = false
    const hiddenMesh = new Mesh(new BoxGeometry(1, 1, 0.2), new MeshBasicMaterial())
    hiddenMesh.position.set(0, 1.5, -1.2)
    hiddenMesh.updateMatrixWorld(true)
    hiddenGroup.add(hiddenMesh)

    const visibleGroup = new Group()
    const visibleMesh = new Mesh(new BoxGeometry(1, 1, 0.2), new MeshBasicMaterial())
    visibleMesh.position.set(0, 1.5, -2.0)
    visibleMesh.updateMatrixWorld(true)
    visibleGroup.add(visibleMesh)

    expect(isAncestryVisible(hiddenMesh)).toBe(false)
    expect(isAncestryVisible(visibleMesh)).toBe(true)

    const mockCanvas = {
      clientWidth: 390,
      clientHeight: 844,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 844 }),
    } as unknown as HTMLCanvasElement
    const picker = new Picker(cam, mockCanvas)
    const hitLog: string[] = []
    picker.register(hiddenMesh, {
      label: () => '隐藏车厢网格',
      onInteract: () => {
        hitLog.push('hidden')
        return 'hidden'
      },
    })
    picker.register(visibleMesh, {
      label: () => '当前可见商务座',
      onInteract: () => {
        hitLog.push('visible')
        return 'visible'
      },
    })

    const res = picker.interactAt(195, 422, true)
    expect(res?.label).toBe('当前可见商务座')
    expect(hitLog).toEqual(['visible'])
  })

  it('根治安卓 Edge/Chrome 锁死页面：移动端 UA、粗指针、无悬停（含手机桌面版网站模式）一律严禁调用 requestPointerLock', () => {
    // 1) 纯函数覆盖各类移动端与桌面端环境信号
    expect(
      canUsePointerLock({
        ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36 EdgA/131.0.0.0',
        coarse: true,
        noHover: true,
        touchPoints: 5,
        hasFineHover: false,
      }),
    ).toBe(false)
    // 安卓开启「桌面版网站」（UA 伪装为 Linux x86_64，但主指针仍是 coarse / hover:none）
    expect(
      canUsePointerLock({
        ua: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
        coarse: true,
        noHover: true,
        touchPoints: 5,
        hasFineHover: false,
      }),
    ).toBe(false)
    // 真正的桌面端浏览器允许 Pointer Lock
    expect(
      canUsePointerLock({
        ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
        coarse: false,
        noHover: false,
        touchPoints: 0,
        hasFineHover: true,
      }),
    ).toBe(true)

    // 2) 安卓真机环境桩下 safeRequestPointerLock 绝不调用原生 requestPointerLock（杜绝弹出 "To show your cursor, switch apps..."）
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36 EdgA/131.0',
      maxTouchPoints: 5,
    })
    const requestPointerLock = vi.fn(() => Promise.resolve())
    let blockedCalled = false
    safeRequestPointerLock({ requestPointerLock } as unknown as HTMLElement, () => {
      blockedCalled = true
    })
    expect(requestPointerLock).not.toHaveBeenCalled()
    expect(blockedCalled).toBe(true)

    // 3) enableMouse=false（触屏设备模式）不向 canvas 注册任何 click/mousedown 监听；且收到触摸时主动释放任何残留 pointerLock
    const winListeners = new Map<string, ((e: unknown) => void)[]>()
    const canvasTypes: string[] = []
    const exitPointerLock = vi.fn()
    vi.stubGlobal('window', {
      addEventListener: (t: string, fn: (e: unknown) => void) => {
        const list = winListeners.get(t) ?? []
        list.push(fn)
        winListeners.set(t, list)
      },
      removeEventListener: () => {},
    })
    vi.stubGlobal('document', {
      pointerLockElement: {},
      exitPointerLock,
      addEventListener: () => {},
      removeEventListener: () => {},
    })
    const dc = new DesktopControls(
      {
        addEventListener: (t: string) => canvasTypes.push(t),
        removeEventListener: () => {},
      } as unknown as HTMLCanvasElement,
      {
        onLook() {},
        onInteract() {},
        onToggleFly() {},
        onToggleDayNight() {},
        onMenu() {},
        onActivity() {},
      },
      { enableMouse: false },
    )
    expect(canvasTypes).toEqual([])
    for (const fn of winListeners.get('touchstart') ?? []) fn({})
    expect(exitPointerLock).toHaveBeenCalledTimes(1)
    dc.dispose()
  })

  it('竖屏左下座椅点击入座 + 入座后全屏 88% 区域单指自由环顾（不弹悬浮摇杆、不误起身）+ 一键看窗外切换', () => {
    let now = 2000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    vi.stubGlobal('document', { documentElement: {}, addEventListener: () => {}, removeEventListener: () => {} })
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '0' }))

    const canvasListeners = new Map<string, (e: unknown) => void>()
    const canvas = {
      clientWidth: 390,
      clientHeight: 844,
      addEventListener: (t: string, fn: (e: unknown) => void) => canvasListeners.set(t, fn),
      removeEventListener: () => {},
      setPointerCapture: () => {},
    } as unknown as HTMLCanvasElement
    const joyEl = {
      classList: { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() },
      style: {} as Record<string, string>,
      offsetWidth: 108,
    } as unknown as HTMLElement
    const knobEl = { style: {} as Record<string, string> } as unknown as HTMLElement
    const onMove = vi.fn()
    const onLook = vi.fn()
    const onTap = vi.fn()

    const tc = new TouchControls(canvas, joyEl, knobEl, {
      onMove,
      onLook,
      onTap,
      onActivity() {},
    })

    // 1) 站立时在竖屏左下半屏（如 y=520 处的蓝色座椅坐垫，高于静止摇杆盘 y=696..844）原地轻点 → 正常触发 onTap 入座！
    canvasListeners.get('pointerdown')?.({ pointerType: 'touch', pointerId: 1, clientX: 110, clientY: 520 })
    now += 60
    canvasListeners.get('pointerup')?.({ pointerType: 'touch', pointerId: 1, clientX: 112, clientY: 521 })
    expect(onTap).toHaveBeenCalledWith(112, 521)

    // 2) 入座后开启 setSeated(true)：在左中/左下客室画面（如 y=540）单指滑动 → 路由为自由转头 onLook（不弹摇杆、不误起身）！
    tc.setSeated(true)
    onMove.mockClear()
    canvasListeners.get('pointerdown')?.({ pointerType: 'touch', pointerId: 2, clientX: 110, clientY: 540 })
    canvasListeners.get('pointermove')?.({ pointerType: 'touch', pointerId: 2, clientX: 175, clientY: 530 })
    canvasListeners.get('pointerup')?.({ pointerType: 'touch', pointerId: 2, clientX: 175, clientY: 530 })
    expect(onLook).toHaveBeenCalledWith(65, -10)
    expect(onMove).not.toHaveBeenCalled()

    // 3) 入座后若主动按住左下角静止摇杆盘（80, 780）前推 → 依然可驱动 onMove 推杆起身
    canvasListeners.get('pointerdown')?.({ pointerType: 'touch', pointerId: 3, clientX: 80, clientY: 780 })
    canvasListeners.get('pointermove')?.({ pointerType: 'touch', pointerId: 3, clientX: 80, clientY: 726 })
    expect(onMove).toHaveBeenLastCalledWith(0, 1)
    canvasListeners.get('pointerup')?.({ pointerType: 'touch', pointerId: 3, clientX: 80, clientY: 726 })

    // 4) 一键「看窗外 ⇄ 看车厢」视角切换验证
    const p = new Player(fullShell)
    p.sitInSeat({ index: 29, label: '6排F座', x: 1.37, z: 3.35, windowSide: 1 }, true)
    expect(p.toggleSeatedView(true)).toBe('window')
    expect(p.toggleSeatedView(true)).toBe('cabin')

    tc.dispose()
  })
})
