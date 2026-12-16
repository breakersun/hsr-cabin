/**
 * 玩家代理：
 * - 行走（胶囊碰撞）
 * - 入座乘车模式（点击任意二等座坐垫平滑落座，1.13m 乘客视高，随靠背后仰联动，推摇杆或按键自动起身回过道）
 * - 自由飞（限制在车厢外壳内）
 * yaw/pitch 约定：Euler YXZ；yaw=0 面向 -Z，yaw=π 面向 +Z（车头方向）。
 */

import { MathUtils, PerspectiveCamera } from 'three'
import type { AABB, CollisionWorld } from '../physics/collision'
import { clampPointToBox } from '../physics/collision'

export interface MoveInput {
  /** 前后 -1..1（前为正） */
  forward: number
  /** 左右 -1..1（右为正） */
  strafe: number
  run: boolean
  /** 自由飞时：额外垂直 -1..1（升为正，桌面 Q/E 或触屏双指） */
  lift?: number
}

export interface SeatPose {
  index: number
  label: string
  x: number
  z: number
  /** 靠左窗 -1 / 中间或过道 0 / 靠右窗 1 */
  windowSide: -1 | 0 | 1
  /** 该车厢对应的安全过道中心 X（缺省 0.14 为 05 车二等座 3+2 过道，04 车商务座 1+2 过道为 -0.27） */
  aisleX?: number
  /** 起身安全落点 Z（缺省等于座位 z；餐车卡座与司机室座椅用于避开餐桌/操纵台碰撞盒） */
  standZ?: number
  /** 落座眼高（缺省 1.13m；吧台高脚凳与司机室气囊减震高座可定制更高视点） */
  seatY?: number
  /** 落座眼位相对座位中心 Z 偏移（缺省 -0.04） */
  seatZOffset?: number
  /** 可选定制初始落座朝向 yaw/pitch（司机室直视前窗双轨、餐车反向卡座面向餐桌等） */
  initialYaw?: number
  initialPitch?: number
  /** 可选「看窗外 / 切视角」交替朝向 */
  altYaw?: number
  altPitch?: number
}

export class Player {
  x = 0
  z = -7.5
  yaw = Math.PI // 面向车头 +Z
  pitch = 0
  eyeY = 1.55
  radius = 0.3
  height = 1.7
  walkSpeed = 1.4
  runSpeed = 3.0
  flySpeed = 4.0
  freeFly = false
  flyY = 1.55
  /** 当前入座座位（null = 站立漫游） */
  seated: SeatPose | null = null
  /** 本次 update 是否发生位移或入座过渡（供闲置检测） */
  moved = false
  /** 姿态出现非有限值被拦截时触发（app 层接 errorGuard 落盘取证） */
  onCorrupt: (() => void) | null = null

  private currentY = 1.55
  private aisleReturn = { x: 0.14, z: -7.5 }
  private seatTransitioning = false
  private targetPos = { x: 0, y: 1.55, z: -7.5 }
  /** 最近一次有限良好姿态（非有限时回退源） */
  private lastGood = { x: 0, z: -7.5, yaw: Math.PI, pitch: 0, flyY: 1.55 }

  constructor(public shell: AABB) {}

  look(dyaw: number, dpitch: number): void {
    this.yaw += dyaw
    this.pitch = MathUtils.clamp(this.pitch + dpitch, (-75 * Math.PI) / 180, (75 * Math.PI) / 180)
    if (this.yaw > Math.PI * 4 || this.yaw < -Math.PI * 4) this.yaw = this.yaw % (Math.PI * 2)
  }

  /** 点击坐垫入座：平滑过渡到座位乘客眼位，始终按目标座位刷新该排安全过道落点（含座位间直接换座/跨车厢换座）。 */
  sitInSeat(pose: SeatPose, portrait = false): void {
    if (this.freeFly) this.freeFly = false
    this.aisleReturn = { x: pose.aisleX ?? 0.14, z: pose.standZ ?? pose.z }
    this.seated = pose
    this.seatTransitioning = true
    const seatY = pose.seatY ?? 1.13
    const seatZOff = pose.seatZOffset ?? -0.04
    this.targetPos = { x: pose.x, y: seatY, z: pose.z + seatZOff }
    if (pose.initialYaw !== undefined) {
      this.yaw = pose.initialYaw
      this.pitch = pose.initialPitch ?? (portrait ? -0.05 : -0.04)
      return
    }
    // 落座时默认面向车头并微偏朝向身旁车窗；竖屏水平视野较窄，偏转角加大至 0.56 rad 让车窗山水立刻映入眼帘
    const side = pose.windowSide !== 0 ? pose.windowSide : pose.x < 0 ? -1 : 1
    const yawBias = pose.windowSide !== 0 ? (portrait ? 0.56 : 0.36) : portrait ? 0.32 : 0.18
    this.yaw = Math.PI - side * yawBias
    this.pitch = portrait ? -0.05 : -0.03
  }

  /** 入座状态下在「侧看全景车窗」与「正看前排桌板/客室/驾驶台」之间一键切换（移动端竖屏极高频操作）。 */
  toggleSeatedView(portrait = false): 'window' | 'cabin' {
    if (!this.seated) return 'cabin'
    if (this.seated.altYaw !== undefined && this.seated.initialYaw !== undefined) {
      const diffToAlt = Math.abs(
        Math.atan2(Math.sin(this.yaw - this.seated.altYaw), Math.cos(this.yaw - this.seated.altYaw)),
      )
      if (diffToAlt > 0.32) {
        this.yaw = this.seated.altYaw
        this.pitch = this.seated.altPitch ?? -0.03
        return 'window'
      }
      this.yaw = this.seated.initialYaw
      this.pitch = this.seated.initialPitch ?? -0.06
      return 'cabin'
    }
    const side = this.seated.windowSide !== 0 ? this.seated.windowSide : this.seated.x < 0 ? -1 : 1
    const winYaw = Math.PI - side * (portrait ? 1.02 : 0.86)
    const cabYaw = Math.PI - side * 0.16
    const diffToWin = Math.abs(Math.atan2(Math.sin(this.yaw - winYaw), Math.cos(this.yaw - winYaw)))
    if (diffToWin > 0.35) {
      this.yaw = winYaw
      this.pitch = -0.03
      return 'window'
    }
    this.yaw = cabYaw
    this.pitch = -0.08
    return 'cabin'
  }

  /** 起身回到该排过道。 */
  standUp(): boolean {
    if (!this.seated) return false
    this.seated = null
    this.seatTransitioning = true
    this.targetPos = { x: this.aisleReturn.x, y: this.eyeY, z: this.aisleReturn.z }
    return true
  }

  /** 每帧推进坐下/起身平滑插值与自身靠背后仰眼位微调。 */
  updateSeatTransition(dt: number, ownReclineProgress = 0): boolean {
    if (!this.seated && !this.seatTransitioning) {
      this.currentY = this.eyeY
      return false
    }
    if (this.seated) {
      this.targetPos.x = this.seated.x
      this.targetPos.y = (this.seated.seatY ?? 1.13) - ownReclineProgress * 0.035
      this.targetPos.z = this.seated.z + (this.seated.seatZOffset ?? -0.04) - ownReclineProgress * 0.075
    }
    const k = Math.min(1, dt * 9.5)
    this.x += (this.targetPos.x - this.x) * k
    this.currentY += (this.targetPos.y - this.currentY) * k
    this.z += (this.targetPos.z - this.z) * k
    const dist = Math.hypot(
      this.targetPos.x - this.x,
      this.targetPos.y - this.currentY,
      this.targetPos.z - this.z,
    )
    if (dist < 0.008) {
      this.x = this.targetPos.x
      this.currentY = this.targetPos.y
      this.z = this.targetPos.z
      if (this.seatTransitioning) {
        this.seatTransitioning = false
        return true
      }
      return false
    }
    this.moved = true
    return true
  }

  move(input: MoveInput, dt: number, world: CollisionWorld): void {
    this.moved = false
    if (input.forward === 0 && input.strafe === 0 && (input.lift ?? 0) === 0) return

    const pushMag = Math.hypot(input.forward, input.strafe)
    // 入座状态下推动摇杆或按 WASD（幅度 > 0.28）自动平滑起身
    if (this.seated) {
      if (pushMag > 0.28) {
        this.standUp()
        this.moved = true
      }
      return
    }
    if (this.seatTransitioning) {
      // 起身过渡接近过道中心且用户持续推摇杆/按键时提前吸附完成并无缝衔接行走，杜绝单手势推摇杆卡半途
      if (pushMag > 0.28 && Math.hypot(this.targetPos.x - this.x, this.targetPos.z - this.z) < 0.24) {
        const safe = world.resolve(this.targetPos.x, this.targetPos.z, 0, 0, 0, this.height, this.radius)
        this.x = safe.x
        this.z = safe.z
        this.currentY = this.eyeY
        this.seatTransitioning = false
      } else {
        return
      }
    }

    const sin = Math.sin(this.yaw)
    const cos = Math.cos(this.yaw)
    const dirX = -sin * input.forward + cos * input.strafe
    const dirZ = -cos * input.forward - sin * input.strafe
    const len = Math.hypot(dirX, dirZ)
    if (this.freeFly) {
      const cp = Math.cos(this.pitch)
      const fx = -sin * cp
      const fy = Math.sin(this.pitch)
      const fz = -cos * cp
      let vx = fx * input.forward + cos * input.strafe
      let vy = fy * input.forward + (input.lift ?? 0)
      let vz = fz * input.forward - sin * input.strafe
      const vlen = Math.hypot(vx, vy, vz)
      if (vlen > 1e-6) {
        vx /= vlen
        vy /= vlen
        vz /= vlen
      }
      const dist = this.flySpeed * dt
      const p = clampPointToBox(
        { x: this.x + vx * dist, y: this.flyY + vy * dist, z: this.z + vz * dist },
        this.shell,
        0.25,
      )
      if (p.x !== this.x || p.y !== this.flyY || p.z !== this.z) this.moved = true
      this.x = p.x
      this.flyY = p.y
      this.z = p.z
      return
    }
    if (len < 1e-6) return
    const speed = input.run ? this.runSpeed : this.walkSpeed
    const dx = (dirX / len) * speed * dt
    const dz = (dirZ / len) * speed * dt
    const res = world.resolve(this.x, this.z, dx, dz, 0, this.height, this.radius)
    if (res.x !== this.x || res.z !== this.z) this.moved = true
    this.x = res.x
    this.z = res.z
  }

  /** 跳转点位（自动解除入座状态）。 */
  teleport(x: number, z: number, yaw: number): void {
    this.seated = null
    this.seatTransitioning = false
    this.x = x
    this.z = z
    this.currentY = this.eyeY
    this.yaw = yaw
    this.pitch = 0
    if (this.freeFly) this.flyY = this.eyeY
  }

  /** 姿态写入相机：YXZ 单一欧拉权威源 + 有限性守卫。 */
  applyToCamera(camera: PerspectiveCamera, rollZ = 0): void {
    if (
      Number.isFinite(this.x) &&
      Number.isFinite(this.z) &&
      Number.isFinite(this.yaw) &&
      Number.isFinite(this.pitch) &&
      Number.isFinite(this.flyY) &&
      Number.isFinite(this.currentY) &&
      Number.isFinite(rollZ)
    ) {
      this.lastGood.x = this.x
      this.lastGood.z = this.z
      this.lastGood.yaw = this.yaw
      this.lastGood.pitch = this.pitch
      this.lastGood.flyY = this.flyY
    } else {
      this.x = this.lastGood.x
      this.z = this.lastGood.z
      this.yaw = this.lastGood.yaw
      this.pitch = this.lastGood.pitch
      this.flyY = this.lastGood.flyY
      this.currentY = this.eyeY
      this.onCorrupt?.()
    }
    camera.rotation.order = 'YXZ'
    camera.rotation.set(this.pitch, this.yaw, rollZ)
    camera.up.set(0, 1, 0)
    const y = this.freeFly ? this.flyY : this.seated || this.seatTransitioning ? this.currentY : this.eyeY
    camera.position.set(this.x, y, this.z)
  }
}
