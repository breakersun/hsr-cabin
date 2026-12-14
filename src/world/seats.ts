/**
 * 二等座 3+2 人体工学座椅（12 排 × 5 座 = 60 座，全 InstancedMesh）：
 * - 真实贴窗布局：A 座紧贴左窗，F 座紧贴右窗，过道净宽 ~0.98m
 * - 圆角瀑布前沿座垫 + 侧翼包覆（支持点击入座）
 * - 人体工学弧形腰托靠背（两档倾角插值 BackrestMachine）+ 刺绣压边白色头枕巾
 * - 圆角椅背小桌板（含水杯凹槽贴图与双铰链支臂，TrayMachine）+ 旋转锁扣与网袋
 * - 悬臂式铝合金横梁底座 + 金属脚踏杆 + 座间电源插座盒 + 零开销贴地软接触阴影
 */

import {
  BoxGeometry,
  Color,
  DynamicDrawUsage,
  Group,
  InstancedMesh,
  Matrix4,
  PlaneGeometry,
  Quaternion,
  Vector3,
} from 'three'
import { makeAabb, type AABB } from '../physics/collision'
import { BackrestMachine, TrayMachine } from '../interaction/machines'
import type { MaterialLibrary } from './materials'
import { mergeBufferGeometries, roundedBoxGeometry } from './geo'

export const SEAT = {
  rows: 12,
  zFirst: 8.15, // 第 1 排（最前）z
  pitch: 0.96, // 12 排覆盖 z ∈ [-2.41, +8.15]，与 6 扇大侧窗对齐
  xTriple: [-1.43, -0.98, -0.53], // A（左靠窗） B（中） C（靠过道）
  xDouble: [0.87, 1.37], // D（靠过道） F（右靠窗）
  letters: ['A', 'B', 'C', 'D', 'F'],
  pivotY: 0.41, // 靠背铰点高度
  backDz: -0.22, // 铰点相对排中心 z
}

export interface SeatRef {
  index: number
  row: number // 0 起
  col: number
  label: string // 如 "5排F座"
  x: number
  z: number
  isWindow: boolean
  back: BackrestMachine
  tray: TrayMachine
}

const DEG = Math.PI / 180
const AXIS_X = new Vector3(1, 0, 0)

export class SeatRows {
  group = new Group()
  colliders: AABB[] = []
  seats: SeatRef[] = []
  private cushionMesh: InstancedMesh
  private backMesh: InstancedMesh
  private headMesh: InstancedMesh
  private pocketMesh: InstancedMesh
  private trayMesh: InstancedMesh
  private dirty = new Set<number>()
  private mStatic = new Matrix4()
  private mBack = new Matrix4()
  private mTray = new Matrix4()
  private pos = new Vector3()
  private quat = new Quaternion()
  private scaleOne = new Vector3(1, 1, 1)
  private scaleTmp = new Vector3(1, 1, 1)
  private highlightColor = new Color(1.55, 1.32, 0.88)
  private normalColor = new Color(1, 1, 1)

  constructor(mats: MaterialLibrary, public shadows: boolean) {
    const n = SEAT.rows * 5

    // 1. 铝合金悬臂支架 + 底部承重横梁 + 后排脚踏横杆 + 座间充电插座盒
    const legGeo = mergeBufferGeometries([
      new BoxGeometry(0.07, 0.28, 0.16).translate(0, 0.14, -0.05), // 中置立柱
      new BoxGeometry(0.14, 0.025, 0.34).translate(0, 0.013, -0.04), // 落地底脚板
      new BoxGeometry(0.43, 0.055, 0.09).translate(0, 0.285, -0.04), // 座下主横梁
      new BoxGeometry(0.36, 0.022, 0.032).translate(0, 0.095, -0.32), // 乘客脚踏杆
      new BoxGeometry(0.065, 0.075, 0.08).translate(0.18, 0.23, -0.1), // 座下五孔/USB 电源盒
    ])

    // 2. 圆角瀑布座垫 + 两侧大腿微包覆侧翼
    const cushionGeo = mergeBufferGeometries([
      roundedBoxGeometry(0.425, 0.096, 0.465, 0.036, 2),
      roundedBoxGeometry(0.058, 0.032, 0.39, 0.015, 1).translate(-0.175, 0.046, -0.02),
      roundedBoxGeometry(0.058, 0.032, 0.39, 0.015, 1).translate(0.175, 0.046, -0.02),
    ])

    // 3. 人体工学腰托靠背 + 两侧肩部侧翼包覆（铰点在局部原点）
    const backGeo = mergeBufferGeometries([
      roundedBoxGeometry(0.41, 0.67, 0.082, 0.032, 2).translate(0, 0.335, 0),
      // 腰托微凸垫
      roundedBoxGeometry(0.34, 0.19, 0.028, 0.014, 1).translate(0, 0.18, 0.042),
      // 左右侧翼包覆条
      roundedBoxGeometry(0.056, 0.48, 0.042, 0.016, 1).translate(-0.172, 0.37, 0.032),
      roundedBoxGeometry(0.056, 0.48, 0.042, 0.016, 1).translate(0.172, 0.37, 0.032),
    ])

    // 4. 白色织物头枕巾（覆于靠背顶部正反面 + 软头枕垫）
    const headGeo = mergeBufferGeometries([
      roundedBoxGeometry(0.31, 0.17, 0.106, 0.026, 2).translate(0, 0.66, 0.018),
      roundedBoxGeometry(0.28, 0.11, 0.022, 0.01, 1).translate(0, 0.63, -0.044), // 背面垂片
    ])

    // 5. 椅背背面护板 + 小桌板旋转锁扣 + 弹性杂物网袋 + 扶手起身握把
    const pocketGeo = mergeBufferGeometries([
      roundedBoxGeometry(0.35, 0.23, 0.026, 0.01, 1).translate(0, 0.22, -0.048), // 下部网袋
      new BoxGeometry(0.33, 0.018, 0.034).translate(0, 0.335, -0.052), // 网袋上沿压条
      new BoxGeometry(0.046, 0.024, 0.024).translate(0, 0.545, -0.052), // 小桌板旋转锁扣
      roundedBoxGeometry(0.24, 0.026, 0.025, 0.01, 1).translate(0, 0.72, -0.042), // 椅顶辅助握槽
    ])

    // 6. 圆角小桌板（含左右双铰链金属感连杆，铰点在局部原点）
    const trayGeo = mergeBufferGeometries([
      roundedBoxGeometry(0.345, 0.235, 0.018, 0.02, 2).translate(0, -0.125, 0),
      new BoxGeometry(0.016, 0.09, 0.014).translate(-0.135, -0.04, 0.008),
      new BoxGeometry(0.016, 0.09, 0.014).translate(0.135, -0.04, 0.008),
    ])

    // 7. 圆弧流线型扶手
    const armGeo = mergeBufferGeometries([
      roundedBoxGeometry(0.052, 0.044, 0.37, 0.018, 2),
      new BoxGeometry(0.038, 0.17, 0.07).translate(0, -0.095, -0.12), // 扶手后支臂
    ])
    const armCount = SEAT.rows * 7

    // 8. 座椅底部软接触阴影贴片（24 块，零 Shadow Pass 成本）
    const shadowPlane = new PlaneGeometry(1, 1)
    shadowPlane.rotateX(-Math.PI / 2)
    const benchShadows = new InstancedMesh(shadowPlane, mats.contactShadow, SEAT.rows * 2)

    const legs = new InstancedMesh(legGeo, mats.seatFrame, n)
    this.cushionMesh = new InstancedMesh(cushionGeo, mats.seatFabric, n)
    this.backMesh = new InstancedMesh(backGeo, mats.seatFabric, n)
    this.headMesh = new InstancedMesh(headGeo, mats.headrest, n)
    this.pocketMesh = new InstancedMesh(pocketGeo, mats.darkPanel, n)
    this.trayMesh = new InstancedMesh(trayGeo, mats.tray, n)
    const arms = new InstancedMesh(armGeo, mats.armrest, armCount)

    this.group.add(benchShadows)
    for (const m of [
      legs,
      this.cushionMesh,
      this.backMesh,
      this.headMesh,
      this.pocketMesh,
      this.trayMesh,
      arms,
    ]) {
      m.castShadow = shadows
      m.receiveShadow = shadows
      m.instanceMatrix.setUsage(DynamicDrawUsage)
      this.group.add(m)
    }

    this.quat.identity()
    let armIdx = 0
    for (let row = 0; row < SEAT.rows; row++) {
      const z = SEAT.zFirst - row * SEAT.pitch
      for (let col = 0; col < 5; col++) {
        const x = col < 3 ? (SEAT.xTriple[col] ?? 0) : (SEAT.xDouble[col - 3] ?? 0)
        const idx = row * 5 + col
        this.mStatic.compose(this.pos.set(x, 0, z), this.quat, this.scaleOne)
        legs.setMatrixAt(idx, this.mStatic)
        this.mStatic.compose(this.pos.set(x, 0.365, z + 0.03), this.quat, this.scaleOne)
        this.cushionMesh.setMatrixAt(idx, this.mStatic)

        const tray = new TrayMachine()
        // 默认在少数无人排（如第 4 排 A 座、第 8 排 F 座）预先放下小桌板配合窗边茶杯电脑营造真实感
        if ((row === 3 && col === 0) || (row === 7 && col === 4)) {
          tray.state = 'deployed'
          tray.openness = 1
        }
        const back = new BackrestMachine()
        if ((row === 5 && col === 0) || (row === 9 && col === 4)) {
          back.state = 'reclined'
          back.progress = 1
        }

        this.seats.push({
          index: idx,
          row,
          col,
          label: `${row + 1}排${SEAT.letters[col]}座`,
          x,
          z,
          isWindow: col === 0 || col === 4,
          back,
          tray,
        })
        this.dirty.add(idx)
      }

      // 扶手：三连座 4 根 + 双连座 3 根（D/F 中间扶手略宽）
      const armSpecs: [number, number][] = [
        [-1.635, 0.9],
        [-1.205, 1.0],
        [-0.755, 1.0],
        [-0.315, 1.0],
        [0.645, 1.0],
        [1.12, 1.35],
        [1.595, 0.9],
      ]
      for (const [ax, sx] of armSpecs) {
        this.mStatic.compose(this.pos.set(ax, 0.575, z + 0.01), this.quat, this.scaleTmp.set(sx, 1, 1))
        arms.setMatrixAt(armIdx, this.mStatic)
        armIdx++
      }

      // 贴地软接触阴影（左三连座 + 右双连座）
      this.mStatic.compose(this.pos.set(-0.98, 0.003, z - 0.06), this.quat, this.scaleTmp.set(1.48, 1, 0.82))
      benchShadows.setMatrixAt(row * 2, this.mStatic)
      this.mStatic.compose(this.pos.set(1.13, 0.003, z - 0.06), this.quat, this.scaleTmp.set(1.12, 1, 0.82))
      benchShadows.setMatrixAt(row * 2 + 1, this.mStatic)

      // 碰撞 AABB：过道 x ∈ [-0.34, +0.64] 净宽 0.98m 完全畅通
      const zc = z - 0.08
      this.colliders.push(
        makeAabb(-0.995, 0.48, zc, 0.65, 0.48, 0.39), // 三连座 x∈[-1.645, -0.345]
        makeAabb(1.145, 0.48, zc, 0.5, 0.48, 0.39), // 双连座 x∈[0.645, 1.645]
      )
    }
    legs.instanceMatrix.needsUpdate = true
    this.cushionMesh.instanceMatrix.needsUpdate = true
    arms.instanceMatrix.needsUpdate = true
    benchShadows.instanceMatrix.needsUpdate = true

    // 高亮支持：instanceColor 初始化为白色（靠背 / 小桌板 / 坐垫 均可拾取高亮）
    for (const mesh of [this.backMesh, this.trayMesh, this.cushionMesh]) {
      for (let i = 0; i < n; i++) mesh.setColorAt(i, this.normalColor)
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    }
  }

  /** 供射线拾取暴露的可交互部件（含坐垫点击入座）。 */
  get pickMeshes(): { back: InstancedMesh; tray: InstancedMesh; cushion: InstancedMesh } {
    return { back: this.backMesh, tray: this.trayMesh, cushion: this.cushionMesh }
  }

  setHighlight(index: number, part: 'back' | 'tray' | 'cushion', on: boolean): void {
    const mesh =
      part === 'back' ? this.backMesh : part === 'tray' ? this.trayMesh : this.cushionMesh
    mesh.setColorAt(index, on ? this.highlightColor : this.normalColor)
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  }

  update(dt: number): boolean {
    let anyAnimating = false
    for (const seat of this.seats) {
      const wasStill = seat.back.state === 'upright' || seat.back.state === 'reclined'
      seat.back.update(dt)
      seat.tray.update(dt)
      const backMoving = seat.back.state === 'reclining' || seat.back.state === 'rising'
      const trayMoving = seat.tray.state === 'deploying' || seat.tray.state === 'retracting'
      if (backMoving || trayMoving || !wasStill) {
        anyAnimating = true
        this.dirty.add(seat.index)
      }
    }
    if (this.dirty.size === 0) return anyAnimating
    for (const idx of this.dirty) {
      const seat = this.seats[idx]
      if (!seat) continue
      // 靠背（头枕巾/背袋随动）：绕 X 轴负角 = 上端向车尾（-Z）后仰
      this.quat.setFromAxisAngle(AXIS_X, -seat.back.angleDeg * DEG)
      this.mBack.compose(this.pos.set(seat.x, SEAT.pivotY, seat.z + SEAT.backDz), this.quat, this.scaleOne)
      this.backMesh.setMatrixAt(idx, this.mBack)
      this.headMesh.setMatrixAt(idx, this.mBack)
      this.pocketMesh.setMatrixAt(idx, this.mBack)
      // 小桌板：挂在靠背背面局部 (0, 0.50, -0.066)，展开 0→+90° 水平朝向后排乘客
      this.quat.setFromAxisAngle(AXIS_X, seat.tray.openness * 90 * DEG)
      this.mTray.compose(this.pos.set(0, 0.5, -0.066), this.quat, this.scaleOne)
      this.mTray.premultiply(this.mBack)
      this.trayMesh.setMatrixAt(idx, this.mTray)
    }
    this.dirty.clear()
    this.backMesh.instanceMatrix.needsUpdate = true
    this.headMesh.instanceMatrix.needsUpdate = true
    this.pocketMesh.instanceMatrix.needsUpdate = true
    this.trayMesh.instanceMatrix.needsUpdate = true
    return anyAnimating
  }
}
