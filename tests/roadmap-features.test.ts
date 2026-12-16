import { describe, expect, it } from 'vitest'
import {
  BusinessSeatMachine,
  LuggageSlotMachine,
  SeatRowRotationMachine,
  WcDoorMachine,
} from '../src/interaction/machines'
import { computeVisibleCarIndices } from '../src/world/consist'
import { advanceSlotBiome, type BiomeId } from '../src/world/windowWorld'

describe('Phase A–C 新增核心状态机', () => {
  it('BusinessSeatMachine：三档循环（坐姿 0 → 半躺 0.5 → 全平 1 → 坐姿 0）平滑插值', () => {
    const m = new BusinessSeatMachine(1.0)
    expect(m.stage).toBe(0)
    expect(m.stageLabel).toBe('坐姿')

    m.cycle()
    expect(m.stage).toBe(1)
    expect(m.stageLabel).toBe('半躺')
    for (let i = 0; i < 20; i++) m.update(0.05)
    expect(m.progress).toBeCloseTo(0.5, 4)

    m.cycle()
    expect(m.stage).toBe(2)
    expect(m.stageLabel).toBe('全平卧姿')
    for (let i = 0; i < 20; i++) m.update(0.05)
    expect(m.progress).toBeCloseTo(1.0, 4)

    m.cycle()
    expect(m.stage).toBe(0)
    for (let i = 0; i < 30; i++) m.update(0.05)
    expect(m.progress).toBeCloseTo(0, 4)
  })

  it('LuggageSlotMachine：空位 → 放上行李 → 稳妥安放 → 取下回空位', () => {
    const m = new LuggageSlotMachine(0.5)
    expect(m.state).toBe('empty')
    expect(m.toggle()).toBe(true)
    expect(m.state).toBe('stowing')
    // 动画中忽略连击
    expect(m.toggle()).toBe(false)
    for (let i = 0; i < 15; i++) m.update(0.05)
    expect(m.state).toBe('stowed')
    expect(m.progress).toBe(1)

    expect(m.toggle()).toBe(true)
    expect(m.state).toBe('retrieving')
    for (let i = 0; i < 15; i++) m.update(0.05)
    expect(m.state).toBe('empty')
    expect(m.progress).toBe(0)
  })

  it('SeatRowRotationMachine：0° ⇄ 180° 平滑旋转（四人面对面模式）', () => {
    const m = new SeatRowRotationMachine(0.8)
    expect(m.angleRad).toBe(0)
    expect(m.toggle()).toBe(true)
    for (let i = 0; i < 20; i++) m.update(0.05)
    expect(m.progress).toBe(1)
    expect(m.angleRad).toBeCloseTo(Math.PI, 4)

    expect(m.toggle()).toBe(false)
    for (let i = 0; i < 20; i++) m.update(0.05)
    expect(m.angleRad).toBeCloseTo(0, 4)
  })

  it('WcDoorMachine：门关时远距自动裁剪，人在里面关门/反锁/解锁时开关与内部永不消失，且内部解锁自动开门', () => {
    const m = new WcDoorMachine(0.5)
    expect(m.isPassable).toBe(false)
    expect(m.isInteriorVisible).toBe(false)
    expect(m.shouldRenderInterior(false)).toBe(false)
    // 即使门完全关闭且未反锁，只要玩家身处包间内（playerInside=true），内部绝不可裁剪消失！
    expect(m.shouldRenderInterior(true)).toBe(true)

    m.toggleDoor()
    m.update(0.1)
    expect(m.isInteriorVisible).toBe(true)
    for (let i = 0; i < 12; i++) m.update(0.05)
    expect(m.isPassable).toBe(true)

    // 1) 在内部点击门扇仅关门不反锁：openness 归零后 shouldRenderInterior(true) 依然保持 true
    expect(m.toggleDoor()).toBe(false)
    for (let i = 0; i < 15; i++) m.update(0.05)
    expect(m.openness).toBe(0)
    expect(m.locked).toBe(false)
    expect(m.shouldRenderInterior(true)).toBe(true)

    // 2) 点击反锁开关：自动关门并上锁
    expect(m.toggleLock()).toBe(true)
    expect(m.open).toBe(false)
    expect(m.locked).toBe(true)
    expect(m.isInteriorVisible).toBe(true)
    expect(m.shouldRenderInterior(true)).toBe(true)

    // 3) 再次点击反锁开关解锁：自动解锁并同步滑开门扇（open = true），一步走出绝不卡门或消失
    expect(m.toggleLock()).toBe(false)
    expect(m.locked).toBe(false)
    expect(m.open).toBe(true)
    expect(m.shouldRenderInterior(true)).toBe(true)
    for (let i = 0; i < 15; i++) m.update(0.05)
    expect(m.isPassable).toBe(true)
  })
})

describe('Phase A 无缝地貌槽位绕回过渡（消除池化瞬切）', () => {
  it('未绕回前保持旧地貌不变，滑出车尾绕回前方后才刷新为新地貌', () => {
    const span = 460
    const slot: { zBase: number; slotBiome: BiomeId; lastCycle: number } = {
      zBase: 100,
      slotBiome: 'waterTown',
      lastCycle: Math.floor(-100 / span), // -1
    }
    // 列车前进 50m，槽位仍在车窗视野内（cycle 仍为 -1）→ 不得瞬切！
    expect(advanceSlotBiome(slot, 50, span, 'metroCity')).toBe(false)
    expect(slot.slotBiome).toBe('waterTown')

    // 列车继续前进到 120m，该槽位滑出车尾绕回前方（cycle 变为 0）→ 切换为新地貌
    expect(advanceSlotBiome(slot, 120, span, 'metroCity')).toBe(true)
    expect(slot.slotBiome).toBe('metroCity')
  })
})

describe('Phase B 多车厢分块距离裁剪（守住移动端性能红线）', () => {
  const cars = [
    { id: 'cafe' as const, zMin: -34.5, zMax: -11.5 },
    { id: 'economy' as const, zMin: -11.5, zMax: 11.5 },
    { id: 'business' as const, zMin: 11.5, zMax: 34.5 },
    { id: 'cab' as const, zMin: 34.5, zMax: 39.0 },
  ]

  it('在二等座中央（z = 0）时仅渲染二等座本身，隐藏远端车厢省 Draw Call', () => {
    const r = computeVisibleCarIndices(0, cars)
    expect(r.currentIdx).toBe(1)
    expect(r.visible).toEqual([false, true, false, false])
  })

  it('走近前通过台（z = 8.0）时提前预加载商务座，餐车与司机室保持裁剪', () => {
    const r = computeVisibleCarIndices(8.0, cars)
    expect(r.currentIdx).toBe(1)
    expect(r.visible).toEqual([false, true, true, false])
  })

  it('进入商务座（z = 24.0）时透过透明玻璃门始终可见司机室', () => {
    const r = computeVisibleCarIndices(24.0, cars)
    expect(r.currentIdx).toBe(2)
    expect(r.visible).toEqual([false, false, true, true])
  })

  it('进入餐车后部（z = -25.0）时仅渲染餐车本身', () => {
    const r = computeVisibleCarIndices(-25.0, cars)
    expect(r.currentIdx).toBe(0)
    expect(r.visible).toEqual([true, false, false, false])
  })

  it('视线感知裁剪：在二等座任意位置（如 z = -7.5 出生点）望向商务座（lookDirZ > 0.04）时全程渲染商务座绝不透出车外，转身望向餐车时切换渲染餐车', () => {
    const forward = computeVisibleCarIndices(-7.5, cars, 3.5, 0.95)
    expect(forward.visible).toEqual([false, true, true, false])

    const backward = computeVisibleCarIndices(6.0, cars, 3.5, -0.9)
    expect(backward.visible).toEqual([true, true, false, false])
  })
})

describe('默认声景与全列驾驶室/餐车入座及碰撞安全验证', () => {
  it('Soundscape 默认开启声音，且无 WebAudio 环境下调用 playHorn / unlockFromGesture / toggle 安全无异常', async () => {
    const { Soundscape } = await import('../src/interaction/soundscape')
    const s = new Soundscape()
    expect(s.enabled).toBe(true)
    expect(() => s.unlockFromGesture()).not.toThrow()
    expect(() => s.playHorn(true)).not.toThrow()
    expect(() => s.playHorn(false)).not.toThrow()
    expect(s.toggle()).toBe(false)
    expect(s.toggle()).toBe(true)
  })

  it('DriverCab 与 CafeCar 全部座位（主/副驾 2 座 + 餐车吧台/卡座 14 座）均可顺畅入座且起身完全无碰撞卡死', async () => {
    const { MeshBasicMaterial, MeshStandardMaterial } = await import('three')
    const { CafeCar, DriverCab } = await import('../src/world/consist')
    const { CollisionWorld, makeAabb } = await import('../src/physics/collision')
    const { Player } = await import('../src/controls/player')

    const std = new MeshStandardMaterial()
    const basic = new MeshBasicMaterial()
    const dummyMats = {
      floor: std,
      ceiling: std,
      wallLower: std,
      wallUpper: std,
      pillar: std,
      glass: std,
      curtain: std,
      seatFabric: std,
      seatFrame: std,
      headrest: std,
      armrest: std,
      tray: std,
      metal: std,
      darkPanel: std,
      luggageRack: std,
      wood: std,
      mirror: std,
      safetyRed: std,
      porcelain: std,
      contactShadow: basic,
      stripOn: std,
      stripDim: std,
      livery: std,
      dispose: () => {},
    }

    const cab = new DriverCab(dummyMats)
    const cafe = new CafeCar(dummyMats)
    expect(cab.seats.length).toBe(2)
    expect(cab.hornMeshRef).toBeTruthy()
    expect(cafe.seats.length).toBe(14)
    expect(cafe.seatByPart('stools', 0)?.label).toContain('吧台')
    expect(cafe.seatByPart('booths', 0)?.label).toContain('卡座')

    const world = new CollisionWorld()
    for (const c of [...cab.chunk.colliders, ...cafe.chunk.colliders]) world.addStatic(c)
    const player = new Player(makeAabb(0, 1.15, 2.25, 1.6, 1.8, 37.5))

    for (const s of [...cab.seats, ...cafe.seats]) {
      player.sitInSeat({
        index: 2000 + s.index,
        label: s.label,
        x: s.x,
        z: s.z,
        windowSide: s.windowSide,
        aisleX: s.aisleX,
        standZ: s.standZ,
        seatY: s.seatY,
        seatZOffset: s.seatZOffset,
        initialYaw: s.initialYaw,
        initialPitch: s.initialPitch,
        altYaw: s.altYaw,
        altPitch: s.altPitch,
      })
      for (let k = 0; k < 40; k++) player.updateSeatTransition(0.03)
      expect(player.seated?.label).toBe(s.label)

      // 起身并验证在落点可自由前后行走不卡碰撞盒
      expect(player.standUp()).toBe(true)
      for (let k = 0; k < 40; k++) player.updateSeatTransition(0.03)
      expect(player.seated).toBeNull()
      const zBefore = player.z
      player.yaw = s.z > 0 ? 0 : Math.PI // 朝车厢纵深畅通方向迈步
      player.move({ forward: 1, strafe: 0, run: false }, 0.1, world)
      expect(Math.abs(player.z - zBefore)).toBeGreaterThan(0.05)
    }
  })
})

