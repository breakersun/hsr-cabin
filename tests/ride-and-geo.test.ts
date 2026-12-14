import { describe, expect, it } from 'vitest'
import { BoxGeometry, CylinderGeometry, PerspectiveCamera } from 'three'
import { Player } from '../src/controls/player'
import { CollisionWorld, makeAabb } from '../src/physics/collision'
import { applyVertexAo, mergeBufferGeometries, roundedBoxGeometry } from '../src/world/geo'

describe('Player 入座乘车与起身机制', () => {
  const shell = makeAabb(0, 1.15, 0, 1.6, 1.75, 11.45)

  it('点击靠窗座入座：平滑降至乘客视高 ~1.13m，靠背后仰联动眼位，点击起身安全返回过道', () => {
    const p = new Player(shell)
    const cam = new PerspectiveCamera()
    p.sitInSeat({ index: 29, label: '6排F座', x: 1.37, z: 3.35, windowSide: 1 })
    expect(p.seated?.label).toBe('6排F座')

    // 推进 1.5s 过渡完成
    for (let i = 0; i < 45; i++) p.updateSeatTransition(1 / 30, 0)
    p.applyToCamera(cam)
    expect(cam.position.x).toBeCloseTo(1.37, 3)
    expect(cam.position.y).toBeCloseTo(1.13, 3)
    expect(cam.position.z).toBeCloseTo(3.31, 2)

    // 自身座椅后仰满档（recline=1）→ 眼位微降并后移
    for (let i = 0; i < 30; i++) p.updateSeatTransition(1 / 30, 1)
    p.applyToCamera(cam)
    expect(cam.position.y).toBeLessThan(1.11)
    expect(cam.position.z).toBeLessThan(3.26)

    // 起身回到该排畅通过道 x ≈ 0.14，视高恢复 1.55m
    expect(p.standUp()).toBe(true)
    expect(p.seated).toBeNull()
    for (let i = 0; i < 45; i++) p.updateSeatTransition(1 / 30, 0)
    p.applyToCamera(cam)
    expect(cam.position.x).toBeCloseTo(0.14, 3)
    expect(cam.position.y).toBeCloseTo(1.55, 3)
  })

  it('入座状态下推动摇杆/WASD 自动触发平滑起身', () => {
    const p = new Player(shell)
    const world = new CollisionWorld()
    p.sitInSeat({ index: 0, label: '1排A座', x: -1.43, z: 8.15, windowSide: -1 })
    for (let i = 0; i < 30; i++) p.updateSeatTransition(1 / 30, 0)
    expect(p.seated).not.toBeNull()

    // 微小死区抖动不起身
    p.move({ forward: 0.1, strafe: 0, run: false }, 0.016, world)
    expect(p.seated).not.toBeNull()

    // 明确推动移动输入 → 自动解除入座
    p.move({ forward: 0.8, strafe: 0, run: false }, 0.016, world)
    expect(p.seated).toBeNull()
  })
})

describe('geo 圆角异构几何合并与烘焙顶点 AO', () => {
  it('roundedBoxGeometry 包围尺寸精确匹配 w × h × d，且单件面数 <= 44 三角形（保障安卓帧率）', () => {
    const g = roundedBoxGeometry(0.42, 0.66, 0.09, 0.03, 2)
    g.computeBoundingBox()
    const bb = g.boundingBox!
    expect(bb.max.x - bb.min.x).toBeCloseTo(0.42, 2)
    expect(bb.max.y - bb.min.y).toBeCloseTo(0.66, 2)
    expect(bb.max.z - bb.min.z).toBeCloseTo(0.09, 2)
    const triCount = (g.index?.count ?? g.attributes.position!.count) / 3
    expect(triCount).toBeLessThanOrEqual(44)
    g.dispose()
  })

  it('mergeBufferGeometries 同时兼容非索引与有索引几何体并保留顶点 AO', () => {
    const g1 = applyVertexAo(roundedBoxGeometry(1, 2, 1, 0.1, 2).toNonIndexed(), 0.5, 1.0)
    const g2 = new BoxGeometry(0.5, 0.5, 0.5)
    const g3 = new CylinderGeometry(0.2, 0.2, 1, 8)
    expect(g1.index).toBeNull()
    expect(g2.index).not.toBeNull()

    const merged = mergeBufferGeometries([g1, g2, g3])
    expect(merged.index).not.toBeNull()
    const col = merged.getAttribute('color')
    expect(col).toBeDefined()
    let minR = 2
    let maxR = 0
    for (let i = 0; i < col.count; i++) {
      const r = col.getX(i)
      if (r < minR) minR = r
      if (r > maxR) maxR = r
    }
    expect(minR).toBeCloseTo(0.5, 2)
    expect(maxR).toBeCloseTo(1.0, 2)
    merged.dispose()
  })
})
