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
import { BackrestMachine, SeatRowRotationMachine, TrayMachine } from '../interaction/machines'
import type { MaterialLibrary } from './materials'
import { mergeBufferGeometries, roundedBoxGeometry, type SharedStaticBuckets } from './geo'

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
  bankIndex: number // 0..23（每排左三连座=row*2，右双连座=row*2+1）
  label: string // 如 "5排F座"
  x: number
  z: number
  isWindow: boolean
  back: BackrestMachine
  tray: TrayMachine
}

export interface SeatBankRef {
  index: number
  row: number
  side: 'left' | 'right'
  centerX: number
  z: number
  label: string
  rotation: SeatRowRotationMachine
}

const DEG = Math.PI / 180
const AXIS_X = new Vector3(1, 0, 0)
const AXIS_Y = new Vector3(0, 1, 0)

export class SeatRows {
  group = new Group()
  colliders: AABB[] = []
  seats: SeatRef[] = []
  banks: SeatBankRef[] = []
  private cushionMesh: InstancedMesh
  private backMesh: InstancedMesh
  private headMesh: InstancedMesh
  private pocketMesh: InstancedMesh
  private trayMesh: InstancedMesh
  private armsMesh: InstancedMesh
  private pedalMesh: InstancedMesh
  private dirty = new Set<number>()
  private dirtyBanks = new Set<number>()
  private mStatic = new Matrix4()
  private mBank = new Matrix4()
  private mBack = new Matrix4()
  private mTray = new Matrix4()
  private pos = new Vector3()
  private quat = new Quaternion()
  private quatBank = new Quaternion()
  private scaleOne = new Vector3(1, 1, 1)
  private scaleTmp = new Vector3(1, 1, 1)
  private highlightColor = new Color(1.55, 1.32, 0.88)
  private normalColor = new Color(1, 1, 1)

  constructor(mats: MaterialLibrary, public shadows: boolean, buckets?: SharedStaticBuckets) {
    const n = SEAT.rows * 5

    // 1. 铝合金悬臂支架 + 底部承重横梁 + 后排脚踏横杆 + 座间充电插座盒
    const legGeo = mergeBufferGeometries([
      new BoxGeometry(0.07, 0.28, 0.16).translate(0, 0.14, -0.05), // 中置立柱
      new BoxGeometry(0.14, 0.025, 0.34).translate(0, 0.013, -0.04), // 落地底脚板
      new BoxGeometry(0.43, 0.055, 0.09).translate(0, 0.285, -0.04), // 座下主横梁
      new BoxGeometry(0.36, 0.022, 0.032).translate(0, 0.095, -0.32), // 乘客脚踏杆
      new BoxGeometry(0.065, 0.075, 0.08).translate(0.18, 0.23, -0.1), // 座下五孔/USB 电源盒
    ])

    // 2. 圆角瀑布座垫 + 两侧大腿微包覆侧翼（主轮廓保留平滑圆角，内嵌细条用精简盒体直降 1.5 万面）
    const cushionGeo = mergeBufferGeometries([
      roundedBoxGeometry(0.425, 0.096, 0.465, 0.036, 1),
      new BoxGeometry(0.054, 0.03, 0.38).translate(-0.175, 0.046, -0.02),
      new BoxGeometry(0.054, 0.03, 0.38).translate(0.175, 0.046, -0.02),
    ])

    // 3. 人体工学腰托靠背 + 两侧肩部侧翼包覆（铰点在局部原点）
    const backGeo = mergeBufferGeometries([
      roundedBoxGeometry(0.41, 0.67, 0.082, 0.032, 1).translate(0, 0.335, 0),
      // 腰托微凸垫
      new BoxGeometry(0.33, 0.18, 0.026).translate(0, 0.18, 0.042),
      // 左右侧翼包覆条
      new BoxGeometry(0.052, 0.47, 0.038).translate(-0.172, 0.37, 0.032),
      new BoxGeometry(0.052, 0.47, 0.038).translate(0.172, 0.37, 0.032),
    ])

    // 4. 白色织物头枕巾 + 靠背网袋内容物（露出一角的《旅途杂志》、安全须知折页与清洁袋，0 新增 Draw Call！）
    const headGeo = mergeBufferGeometries([
      roundedBoxGeometry(0.31, 0.17, 0.106, 0.026, 1).translate(0, 0.66, 0.018),
      new BoxGeometry(0.28, 0.11, 0.02).translate(0, 0.63, -0.044), // 背面垂片
      // 网袋内露出一角的《旅途杂志》与安全须知折页
      new BoxGeometry(0.145, 0.12, 0.008).rotateZ(0.07).translate(-0.075, 0.31, -0.055),
      new BoxGeometry(0.11, 0.105, 0.006).rotateZ(-0.05).translate(0.072, 0.305, -0.056),
    ])

    // 5. 椅背背面护板 + 小桌板旋转锁扣 + 弹性杂物网袋 + 扶手起身握把
    const pocketGeo = mergeBufferGeometries([
      new BoxGeometry(0.34, 0.225, 0.024).translate(0, 0.22, -0.048), // 下部网袋
      new BoxGeometry(0.33, 0.018, 0.034).translate(0, 0.335, -0.052), // 网袋上沿压条
      new BoxGeometry(0.046, 0.024, 0.024).translate(0, 0.545, -0.052), // 小桌板旋转锁扣
      new BoxGeometry(0.23, 0.024, 0.024).translate(0, 0.72, -0.042), // 椅顶辅助握槽
    ])

    // 6. 圆角小桌板（含左右双铰链金属感连杆，铰点在局部原点）
    const trayGeo = mergeBufferGeometries([
      roundedBoxGeometry(0.345, 0.235, 0.018, 0.02, 1).translate(0, -0.125, 0),
      new BoxGeometry(0.016, 0.09, 0.014).translate(-0.135, -0.04, 0.008),
      new BoxGeometry(0.016, 0.09, 0.014).translate(0.135, -0.04, 0.008),
    ])

    // 7. 圆弧流线型扶手
    const armGeo = mergeBufferGeometries([
      roundedBoxGeometry(0.052, 0.044, 0.37, 0.018, 1),
      new BoxGeometry(0.038, 0.17, 0.07).translate(0, -0.095, -0.12), // 扶手后支臂
    ])
    const armCount = SEAT.rows * 7

    // 8. 座椅底部软接触阴影贴片（24 块，零 Shadow Pass 成本）
    const shadowPlane = new PlaneGeometry(1, 1)
    shadowPlane.rotateX(-Math.PI / 2)
    const benchShadows = new InstancedMesh(shadowPlane, mats.contactShadow, SEAT.rows * 2)

    // 9. 过道侧整排 180° 旋转脚踏锁扣（24 组，点击即可将整排转向形成四人面对面模式）
    const pedalGeo = roundedBoxGeometry(0.095, 0.048, 0.15, 0.012, 1)
    this.pedalMesh = new InstancedMesh(pedalGeo, mats.metal, SEAT.rows * 2)

    const legs = buckets ? null : new InstancedMesh(legGeo, mats.seatFrame, n)
    this.cushionMesh = new InstancedMesh(cushionGeo, mats.seatFabric, n)
    this.backMesh = new InstancedMesh(backGeo, mats.seatFabric, n)
    this.headMesh = new InstancedMesh(headGeo, mats.headrest, n)
    this.pocketMesh = new InstancedMesh(pocketGeo, mats.darkPanel, n)
    this.trayMesh = new InstancedMesh(trayGeo, mats.tray, n)
    this.armsMesh = new InstancedMesh(armGeo, mats.armrest, armCount)

    this.pedalMesh.frustumCulled = false
    this.group.add(benchShadows, this.pedalMesh)
    const instancedList = [
      this.cushionMesh,
      this.backMesh,
      this.headMesh,
      this.pocketMesh,
      this.trayMesh,
      this.armsMesh,
    ]
    if (legs) instancedList.unshift(legs)
    for (const m of instancedList) {
      m.castShadow = shadows
      m.receiveShadow = shadows
      m.frustumCulled = false
      m.instanceMatrix.setUsage(DynamicDrawUsage)
      this.group.add(m)
    }

    this.quat.identity()
    for (let row = 0; row < SEAT.rows; row++) {
      const z = SEAT.zFirst - row * SEAT.pitch
      // 左右两组座椅排（用于 180° 整排旋转）
      const leftBankIdx = row * 2
      const rightBankIdx = row * 2 + 1
      this.banks.push(
        {
          index: leftBankIdx,
          row,
          side: 'left',
          centerX: -0.98,
          z,
          label: `${row + 1}排左三连座`,
          rotation: new SeatRowRotationMachine(),
        },
        {
          index: rightBankIdx,
          row,
          side: 'right',
          centerX: 1.12,
          z,
          label: `${row + 1}排右双连座`,
          rotation: new SeatRowRotationMachine(),
        },
      )

      // 过道侧脚踏旋转触发器
      this.mStatic.compose(this.pos.set(-0.33, 0.04, z + 0.06), this.quat, this.scaleOne)
      this.pedalMesh.setMatrixAt(leftBankIdx, this.mStatic)
      this.mStatic.compose(this.pos.set(0.63, 0.04, z + 0.06), this.quat, this.scaleOne)
      this.pedalMesh.setMatrixAt(rightBankIdx, this.mStatic)

      for (let col = 0; col < 5; col++) {
        const x = col < 3 ? (SEAT.xTriple[col] ?? 0) : (SEAT.xDouble[col - 3] ?? 0)
        const idx = row * 5 + col
        if (buckets) {
          buckets.darkPanel.push(legGeo.clone().translate(x, 0, z))
        } else if (legs) {
          this.mStatic.compose(this.pos.set(x, 0, z), this.quat, this.scaleOne)
          legs.setMatrixAt(idx, this.mStatic)
        }

        const tray = new TrayMachine()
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
          bankIndex: col < 3 ? leftBankIdx : rightBankIdx,
          label: `${row + 1}排${SEAT.letters[col]}座`,
          x,
          z,
          isWindow: col === 0 || col === 4,
          back,
          tray,
        })
        this.dirty.add(idx)
      }
      this.dirtyBanks.add(leftBankIdx)
      this.dirtyBanks.add(rightBankIdx)

      // 贴地软接触阴影（左三连座 + 右双连座）
      this.mStatic.compose(this.pos.set(-0.98, 0.003, z - 0.06), this.quat, this.scaleTmp.set(1.48, 1, 0.82))
      benchShadows.setMatrixAt(leftBankIdx, this.mStatic)
      this.mStatic.compose(this.pos.set(1.13, 0.003, z - 0.06), this.quat, this.scaleTmp.set(1.12, 1, 0.82))
      benchShadows.setMatrixAt(rightBankIdx, this.mStatic)

      // 碰撞 AABB：过道 x ∈ [-0.34, +0.64] 净宽 0.98m 完全畅通
      const zc = z - 0.08
      this.colliders.push(
        makeAabb(-0.995, 0.48, zc, 0.65, 0.48, 0.39), // 三连座 x∈[-1.645, -0.345]
        makeAabb(1.145, 0.48, zc, 0.5, 0.48, 0.39), // 双连座 x∈[0.645, 1.645]
      )
    }
    if (legs) legs.instanceMatrix.needsUpdate = true
    this.pedalMesh.instanceMatrix.needsUpdate = true
    benchShadows.instanceMatrix.needsUpdate = true

    // 高亮支持：instanceColor 初始化为白色
    for (const mesh of [this.backMesh, this.trayMesh, this.cushionMesh, this.pedalMesh]) {
      const cnt = mesh.count
      for (let i = 0; i < cnt; i++) mesh.setColorAt(i, this.normalColor)
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    }

    this.update(0)
  }

  /** 供射线拾取暴露的可交互部件（含坐垫入座 + 整排旋转脚踏）。 */
  get pickMeshes(): {
    back: InstancedMesh
    tray: InstancedMesh
    cushion: InstancedMesh
    pedal: InstancedMesh
  } {
    return {
      back: this.backMesh,
      tray: this.trayMesh,
      cushion: this.cushionMesh,
      pedal: this.pedalMesh,
    }
  }

  /** 点击过道脚踏触发整排 180° 旋转（四人面对面模式）。 */
  toggleBankRotation(bankIndex: number): string {
    const bank = this.banks[bankIndex]
    if (!bank) return ''
    const rev = bank.rotation.toggle()
    this.dirtyBanks.add(bankIndex)
    return rev ? `${bank.label} 已旋转 180°（面对面模式）` : `${bank.label} 已恢复正向朝前`
  }

  setHighlight(index: number, part: 'back' | 'tray' | 'cushion' | 'pedal', on: boolean): void {
    const mesh =
      part === 'back'
        ? this.backMesh
        : part === 'tray'
          ? this.trayMesh
          : part === 'cushion'
            ? this.cushionMesh
            : this.pedalMesh
    mesh.setColorAt(index, on ? this.highlightColor : this.normalColor)
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  }

  private updateBankMatrices(bank: SeatBankRef): void {
    const angle = bank.rotation.angleRad
    this.quatBank.setFromAxisAngle(AXIS_Y, angle)
    this.mBank.compose(this.pos.set(bank.centerX, 0, bank.z), this.quatBank, this.scaleOne)

    // 刷新该排坐垫与扶手
    const cols = bank.side === 'left' ? [0, 1, 2] : [3, 4]
    for (const col of cols) {
      const idx = bank.row * 5 + col
      const seat = this.seats[idx]
      if (!seat) continue
      const lx = seat.x - bank.centerX
      this.quat.identity()
      this.mStatic.compose(this.pos.set(lx, 0.365, 0.03), this.quat, this.scaleOne)
      this.mStatic.premultiply(this.mBank)
      this.cushionMesh.setMatrixAt(idx, this.mStatic)
      this.dirty.add(idx)
    }

    const armSpecs: [number, number][] =
      bank.side === 'left'
        ? [
            [-1.635, 0.9],
            [-1.205, 1.0],
            [-0.755, 1.0],
            [-0.315, 1.0],
          ]
        : [
            [0.645, 1.0],
            [1.12, 1.35],
            [1.595, 0.9],
          ]
    const armBase = bank.row * 7 + (bank.side === 'left' ? 0 : 4)
    this.quat.identity()
    armSpecs.forEach(([ax, sx], k) => {
      this.mStatic.compose(this.pos.set(ax - bank.centerX, 0.575, 0.01), this.quat, this.scaleTmp.set(sx, 1, 1))
      this.mStatic.premultiply(this.mBank)
      this.armsMesh.setMatrixAt(armBase + k, this.mStatic)
    })
  }

  update(dt: number): boolean {
    let anyAnimating = false
    for (const bank of this.banks) {
      if (bank.rotation.update(dt)) {
        anyAnimating = true
        this.dirtyBanks.add(bank.index)
      }
    }
    if (this.dirtyBanks.size > 0) {
      for (const bi of this.dirtyBanks) {
        const bank = this.banks[bi]
        if (bank) this.updateBankMatrices(bank)
      }
      this.dirtyBanks.clear()
      this.cushionMesh.instanceMatrix.needsUpdate = true
      this.armsMesh.instanceMatrix.needsUpdate = true
    }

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
      const bank = this.banks[seat.bankIndex]
      const angle = bank ? bank.rotation.angleRad : 0
      const cx = bank ? bank.centerX : seat.x
      const lx = seat.x - cx

      this.quatBank.setFromAxisAngle(AXIS_Y, angle)
      this.mBank.compose(this.pos.set(cx, 0, seat.z), this.quatBank, this.scaleOne)

      // 靠背（头枕巾/背袋随动）：绕局部 X 轴负角 = 上端向后仰，再叠加整排旋转矩阵
      this.quat.setFromAxisAngle(AXIS_X, -seat.back.angleDeg * DEG)
      this.mBack.compose(this.pos.set(lx, SEAT.pivotY, SEAT.backDz), this.quat, this.scaleOne)
      this.mBack.premultiply(this.mBank)
      this.backMesh.setMatrixAt(idx, this.mBack)
      this.headMesh.setMatrixAt(idx, this.mBack)
      this.pocketMesh.setMatrixAt(idx, this.mBack)
      // 小桌板：挂在靠背背面局部 (0, 0.50, -0.066)，展开 0→+90°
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
