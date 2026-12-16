/**
 * 装配层：把 引擎/PMREM环境光/车厢/人体工学座椅/全套内饰/感应门/24h多地貌窗外景/入座乘车/音效/HUD 装成应用。
 * 分帧生成场景（每帧一步，带进度条），失败时降级到错误页。
 */

import { DirectionalLight, Group, HemisphereLight, PointLight, Vector3 } from 'three'
import { Engine } from './engine'
import { AdaptiveGovernor } from './quality/adaptive'
import { collectSignals, detectTier, qualityForTier, type QualitySettings, type Tier } from './quality/detect'
import { CollisionWorld, makeAabb } from './physics/collision'
import { DayNightController } from './interaction/dayNight'
import { Picker } from './interaction/pick'
import { Soundscape } from './interaction/soundscape'
import { Player } from './controls/player'
import { TouchControls } from './controls/touch'
import { DesktopControls, safeRequestPointerLock } from './controls/desktop'
import { buildCabinEnvironment, buildMaterials } from './world/materials'
import { createStaticBuckets } from './world/geo'
import { buildCabin, CAR } from './world/cabin'
import { SeatRows, type SeatRef } from './world/seats'
import { Interior } from './world/interior'
import { DoorSystem } from './world/doors'
import {
  BUSINESS_AISLE_X,
  BusinessCar,
  CafeCar,
  computeVisibleCarIndices,
  DriverCab,
  type BusinessSeatRef,
  type CarChunk,
  type CustomCarSeatRef,
} from './world/consist'
import { BIOME_LABELS, WEATHER_LABELS, WindowWorld } from './world/windowWorld'
import { Hud, type JumpPoint } from './ui/hud'
import { DebugPanel } from './ui/debugPanel'
import { ErrorGuard } from './ui/errorGuard'

const nextFrame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()))

function isTouchDevice(): boolean {
  return (
    window.matchMedia('(pointer: coarse)').matches ||
    window.matchMedia('(hover: none)').matches ||
    'ontouchstart' in window ||
    /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(navigator.userAgent)
  )
}

function isPortraitViewport(): boolean {
  return window.innerHeight > window.innerWidth
}

function updateBoot(pct: number, step: string): void {
  const fill = document.getElementById('boot-fill')
  const label = document.getElementById('boot-step')
  if (fill) fill.style.width = `${pct}%`
  if (label) label.textContent = step
}

export async function bootApp(): Promise<void> {
  const canvas = document.getElementById('scene') as HTMLCanvasElement
  const touch = isTouchDevice()

  // ---- 画质档探测 ----
  updateBoot(6, '设备性能探测')
  await nextFrame()
  const signals = collectSignals()
  const tier = detectTier(signals)
  let quality: QualitySettings = qualityForTier(tier)
  let qualityMode: 'auto' | Tier = 'auto'

  // ---- 引擎 ----
  let engine: Engine
  try {
    engine = new Engine(canvas, quality)
  } catch (err) {
    showGlError(err)
    return
  }
  const scene = engine.scene
  const camera = engine.camera

  // ---- PMREM 室内环境反射贴图 & PBR 多通道材质 ----
  updateBoot(14, '烘焙车厢环境光与程序化材质')
  await nextFrame()
  const cabinEnv = buildCabinEnvironment(engine.renderer)
  scene.environment = cabinEnv.envMap
  const mats = buildMaterials(quality.textureScale)

  // ---- 05车：二等座车厢（共享静态材质桶合批，省 6 Draw Calls）----
  updateBoot(26, '搭建 05 车二等座车厢与可连通风挡')
  await nextFrame()
  const sharedBuckets = createStaticBuckets()
  const economyGroup = new Group()
  const cabin = buildCabin(mats, quality.textureScale, { buckets: sharedBuckets, openGangways: true })
  economyGroup.add(cabin.group)
  const world = new CollisionWorld()
  for (const c of cabin.colliders) world.addStatic(c)

  // ---- 12 排 3+2 人体工学座椅（含整排 180° 旋转与靠背网袋读物）+ 全列 3 处自动感应门 ----
  updateBoot(38, '安装 12 排人体工学 3+2 座椅与全列自动感应门')
  await nextFrame()
  const seats = new SeatRows(mats, quality.shadows, sharedBuckets)
  economyGroup.add(seats.group)
  for (const c of seats.colliders) world.addStatic(c)

  const doors = new DoorSystem(
    [
      { id: 'doorF', z: CAR.vestibuleZ },
      { id: 'doorR', z: -CAR.vestibuleZ },
      { id: 'doorCab', z: 34.42 },
    ],
    mats,
    sharedBuckets,
  )
  scene.add(doors.group)
  doors.doors.forEach((d, i) => world.setDynamic(d.id, doors.collider(i)))
  doors.setOnPassableChange((id, passable) => {
    const i = doors.doors.findIndex((d) => d.id === id)
    if (i >= 0) world.setDynamic(id, passable ? null : doors.collider(i))
    if (passable) sound.playDoorSound()
  })

  // ---- 客室内饰、可进入卫生间与行李架交互（统一提交跨模块静态几何桶）----
  updateBoot(52, '布置行李架、电茶炉、可进入卫生间与随身微道具')
  await nextFrame()
  const interior = new Interior(mats, quality.shadows, sharedBuckets)
  economyGroup.add(interior.group)
  for (const c of interior.colliders) world.addStatic(c)
  world.setDynamic('wcDoor', interior.wcDoorCollider)
  interior.setOnWcPassableChange((passable) => {
    world.setDynamic('wcDoor', passable ? null : interior.wcDoorCollider)
  })
  scene.add(economyGroup)

  // ---- 多车厢编组：06车 餐车 + 04车 商务座 + 01车 司机室（按距离分块裁剪）----
  updateBoot(70, '编组 04 车商务座、06 车餐车吧台与 01 车司机室')
  await nextFrame()
  const cafeCar = new CafeCar(mats)
  const businessCar = new BusinessCar(mats)
  const driverCab = new DriverCab(mats)
  for (const car of [cafeCar.chunk, businessCar.chunk, driverCab.chunk]) {
    scene.add(car.group)
    for (const c of car.colliders) world.addStatic(c)
  }

  const carChunks: CarChunk[] = [
    cafeCar.chunk,
    {
      id: 'economy',
      carNumber: '05车',
      name: '二等座',
      zMin: -CAR.halfL,
      zMax: CAR.halfL,
      group: economyGroup,
      colliders: [],
    },
    businessCar.chunk,
    driverCab.chunk,
  ]

  // ---- 24h 多地貌与多天气窗外世界 ----
  updateBoot(84, '构建 24h 多地形多天气窗外世界')
  await nextFrame()
  const windowWorld = new WindowWorld(quality.textureScale, quality.sceneryLayers)
  scene.add(windowWorld.group)

  // ---- 光照（半球天光 + 动态太阳斜射光 + 客室/邻车柔光补光）----
  updateBoot(92, '校准 24h 动态光影')
  await nextFrame()
  const hemi = new HemisphereLight(0xfff5e4, 0x6b707a, 0.85)
  scene.add(hemi)
  const sun = new DirectionalLight(0xfff2dd, 1.1)
  sun.position.set(28, 26, 8)
  if (quality.shadows) {
    sun.castShadow = true
    sun.shadow.mapSize.set(quality.shadowMapSize, quality.shadowMapSize)
    const sc = sun.shadow.camera
    sc.left = -14
    sc.right = 14
    sc.top = 14
    sc.bottom = -14
    sc.near = 4
    sc.far = 75
    sun.shadow.bias = -0.0006
  }
  scene.add(sun)
  scene.add(sun.target)
  const points = [
    new PointLight(0xffddb0, 0.42, 11, 1.5),
    new PointLight(0xffddb0, 0.42, 11, 1.5),
    new PointLight(0xffe5c2, 0.36, 8, 1.5),
  ]
  points[0]?.position.set(0.1, 2.12, 5.2)
  points[1]?.position.set(0.1, 2.12, -0.6)
  points[2]?.position.set(0.1, 2.12, -6.8)
  for (const p of points) scene.add(p)

  // ---- 崩溃诊断加固 ----
  const guard = ErrorGuard.install()
  engine.onError = (err, where) => {
    const e = err instanceof Error ? err : { message: String(err), stack: undefined }
    guard.report(where === 'frame' ? 'frame' : 'render', e.message.slice(0, 160), e.stack)
  }
  engine.onContextEvent = (lost) => {
    if (lost) guard.onContextLost()
    else guard.onContextRestored()
  }
  guard.startHeartbeat(() => {
    const mem = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory
    return { heapMB: mem ? +(mem.usedJSHeapSize / 1048576).toFixed(1) : null, tier: engine.quality.tier }
  })

  // ---- 玩家、24h 时间控制器与程序化声景 ----
  updateBoot(97, '连接全列乘车交互与控制系统')
  await nextFrame()
  const shell = makeAabb(0, 1.15, 2.25, CAR.halfW - 0.05, CAR.height / 2 + 0.6, 36.7)
  const player = new Player(shell)
  player.onCorrupt = () => guard.report('camera', '相机姿态出现非有限值（NaN/Inf），已回退最近良好姿态')

  const dayNight = new DayNightController(0.8)
  dayNight.autoCycle = true // 默认开启舒缓的 24h 时间连续演化
  dayNight.setHour(15.6) // 从午后暖阳出发，约 30 秒即可迎来震撼的金色夕阳与晚霞！

  const sound = new Soundscape(true)
  const unlockAudio = (): void => sound.unlockFromGesture()
  window.addEventListener('pointerdown', unlockAudio, { passive: true })
  window.addEventListener('touchstart', unlockAudio, { passive: true })
  window.addEventListener('keydown', (e) => {
    sound.unlockFromGesture()
    if (e.code === 'KeyH' && !e.repeat) {
      if (!sound.enabled) sound.setEnabled(true)
      sound.playHorn(true)
      hud.toast('呜—— 已拉响复兴号双音风笛', 1600)
    }
  })

  let resumeTipEl: HTMLElement | null = null
  let touchControlsRef: TouchControls | null = null

  const sitAtSeat = (s: SeatRef): string => {
    const windowSide: -1 | 0 | 1 = s.col === 0 ? -1 : s.col === 4 ? 1 : 0
    player.sitInSeat(
      {
        index: s.index,
        label: s.label,
        x: s.x,
        z: s.z,
        windowSide,
        aisleX: 0.14,
      },
      isPortraitViewport(),
    )
    touchControlsRef?.setSeated(true)
    resumeTipEl?.classList.remove('show')
    engine.scenicHold = true
    engine.noteActivity()
    return `已入座 ${s.label} · 单指滑屏环顾，下方可一键看窗外或开桌板`
  }

  const sitAtBusinessSeat = (s: BusinessSeatRef): string => {
    player.sitInSeat(
      {
        index: 1000 + s.index,
        label: s.label,
        x: s.x,
        z: s.z,
        windowSide: s.windowSide,
        aisleX: BUSINESS_AISLE_X,
      },
      isPortraitViewport(),
    )
    touchControlsRef?.setSeated(true)
    resumeTipEl?.classList.remove('show')
    engine.scenicHold = true
    engine.noteActivity()
    return `已入座 ${s.label} · 单指滑屏环顾，下方可切换三档躺姿`
  }

  const sitAtCustomSeat = (s: CustomCarSeatRef, baseIndex: number, suffix: string): string => {
    player.sitInSeat(
      {
        index: baseIndex + s.index,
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
      },
      isPortraitViewport(),
    )
    touchControlsRef?.setSeated(true)
    resumeTipEl?.classList.remove('show')
    engine.scenicHold = true
    engine.noteActivity()
    return `已入座 ${s.label} · ${suffix}`
  }

  const triggerHorn = (): string => {
    if (!sound.enabled) sound.setEnabled(true)
    sound.playHorn(true)
    engine.noteActivity()
    return '呜—— 已拉响复兴号双音风笛'
  }

  const hud = new Hud(touch, {
    onJump: (p: JumpPoint) => {
      player.teleport(p.x, p.z, p.yaw)
      touchControlsRef?.setSeated(false)
      engine.scenicHold = false
      engine.noteActivity()
      hud.toast(`已前往：${p.name}`)
    },
    onSitWindow: () => {
      // 01 车司机室：直接坐上中央主驾座椅掌舵
      if (player.z >= 34.3 && driverCab.seats[0]) {
        hud.toast(sitAtCustomSeat(driverCab.seats[0], 3000, '正对前窗双轨枕木，下方可一键拉响风笛'))
        return
      }
      // 04 车商务座：就近入座商务舱全景靠窗座
      if (player.z >= 11.5 && businessCar.seats.length > 0) {
        let best = businessCar.seats[6] ?? businessCar.seats[0]!
        let bestDist = Infinity
        for (const s of businessCar.seats) {
          if (s.windowSide === 0) continue
          const d = Math.abs(s.z - player.z)
          if (d < bestDist) {
            bestDist = d
            best = s
          }
        }
        hud.toast(sitAtBusinessSeat(best))
        return
      }
      // 06 车餐车：就近入座观景吧台座或软包卡座
      if (player.z <= -11.5 && cafeCar.seats.length > 0) {
        let best = cafeCar.seats[4] ?? cafeCar.seats[0]!
        let bestDist = Infinity
        for (const s of cafeCar.seats) {
          const d = Math.abs(s.z - player.z)
          if (d < bestDist) {
            bestDist = d
            best = s
          }
        }
        hud.toast(sitAtCustomSeat(best, 2000, '单指滑屏赏景，下方可一键点现磨咖啡'))
        return
      }
      // 05 车二等座：6 排 F 座（右侧黄金全景窗位，index = 5*5 + 4 = 29）
      const fav = seats.seats[29] ?? seats.seats[0]
      if (fav) hud.toast(sitAtSeat(fav))
    },
    onStandUp: () => {
      if (player.standUp()) {
        touchControlsRef?.setSeated(false)
        engine.scenicHold = false
        engine.noteActivity()
        hud.toast('已起身返回过道')
      }
    },
    onToggleSeatView: () => {
      const mode = player.toggleSeatedView(isPortraitViewport())
      engine.noteActivity()
      const isCab = (player.seated?.index ?? 0) >= 3000
      hud.toast(
        mode === 'window'
          ? isCab
            ? '视角已转向侧观察窗与并行轨道'
            : '视角已转向全景车窗'
          : isCab
            ? '视角已回正前方双轨与三联仪表台'
            : '视角已回正前方客室',
        1400,
      )
    },
    onSeatFeature: () => {
      if (!player.seated) return
      if (player.seated.index >= 3000) {
        hud.toast(triggerHorn(), 1600)
        return
      }
      if (player.seated.index >= 2000) {
        const msg = cafeCar.pressCoffee()
        if (cafeCar.coffeeMachine.state === 'dispensing') sound.playBoilerPour()
        engine.noteActivity()
        hud.toast(msg, 1800)
        return
      }
      if (player.seated.index >= 1000) {
        const bs = businessCar.seats[player.seated.index - 1000]
        if (!bs) return
        bs.machine.cycle()
        sound.playTrayClick()
        engine.noteActivity()
        hud.toast(`${bs.label} 已切换为：${bs.machine.stageLabel}`, 1600)
        return
      }
      const es = seats.seats[player.seated.index]
      if (!es) return
      if (es.row > 0) {
        const frontSeat = seats.seats[(es.row - 1) * 5 + es.col]
        if (frontSeat) {
          frontSeat.tray.toggle()
          sound.playTrayClick()
          engine.noteActivity()
          hud.toast(frontSeat.tray.state === 'deploying' ? '面前小桌板已展开' : '面前小桌板已收起', 1600)
          return
        }
      }
      es.back.toggle()
      sound.playTrayClick()
      engine.noteActivity()
      hud.toast(es.back.state === 'reclining' ? `${es.label} 靠背后仰调节` : `${es.label} 靠背恢复直立`, 1600)
    },
    onToggleDayNight: () => {
      dayNight.toggle()
      engine.noteActivity()
      hud.toast(dayNight.mode === 'night' ? '切换到夜晚' : '切换到白天')
    },
    onToggleAutoTime: () => {
      dayNight.autoCycle = !dayNight.autoCycle
      engine.noteActivity()
      hud.toast(dayNight.autoCycle ? '24h 时间自动流逝：已开启' : '时间已锁定在当前时刻')
    },
    onTimePreset: (preset) => {
      dayNight.setPreset(preset)
      engine.noteActivity()
      const names = { dawn: '清晨朝霞', day: '晴朗白昼', sunset: '金色夕阳', dusk: '蓝调暮色', night: '静谧夜晚' }
      hud.toast(`天光已切换至：${names[preset]}`)
    },
    onWeather: (w) => {
      windowWorld.setWeather(w)
      engine.noteActivity()
      hud.toast(`天气已切换至：${WEATHER_LABELS[w]}`)
    },
    onBiome: (bm) => {
      windowWorld.setBiome(bm)
      engine.noteActivity()
      hud.toast(bm === 'auto' ? '窗外地形：随旅程自动巡礼' : `窗外地形：${BIOME_LABELS[bm]}`)
    },
    onStationStop: () => {
      if (windowWorld.journeyPhase !== 'cruising') {
        hud.toast('列车当前正在进出站流程中')
        return
      }
      if (windowWorld.tunnel.phase !== 'idle') {
        hud.toast('穿山隧道中，出隧道后即将进站')
        return
      }
      windowWorld.triggerStationStop()
      engine.noteActivity()
      hud.toast(`列车开始减速，即将停靠：${windowWorld.nextStation}站`)
    },
    onToggleSound: () => {
      const on = sound.toggle()
      engine.noteActivity()
      hud.toast(on ? '车厢环境音效：已开启' : '车厢环境音效：已静音')
    },
    onHorn: () => {
      hud.toast(triggerHorn(), 1600)
    },
    onQuality: (q) => {
      qualityMode = q
      const t = q === 'auto' ? detectTier(collectSignals()) : q
      applyTier(t, false)
      hud.toast(
        q === 'auto'
          ? `画质：自动（${t === 'low' ? '低' : t === 'mid' ? '中' : '高'}档）`
          : `画质：已锁定 ${q === 'low' ? '低' : q === 'mid' ? '中' : '高'}档`,
      )
    },
    onToggleFly: () => {
      if (player.seated) player.standUp()
      player.freeFly = !player.freeFly
      engine.scenicHold = false
      engine.noteActivity()
      hud.toast(player.freeFly ? '自由飞行：开（免碰撞，限全列内）' : '自由飞行：关')
    },
    onToggleDemo: () => {
      engine.demoMode = !engine.demoMode
      hud.toast(engine.demoMode ? '常亮演示：开（禁用闲置省电）' : '常亮演示：关')
    },
    onFullscreen: () => {
      if (document.fullscreenElement) void document.exitFullscreen()
      else void document.documentElement.requestFullscreen?.().catch(() => hud.toast('当前浏览器不支持全屏'))
    },
  })

  const picker = new Picker(camera, canvas)

  // ---- 交互注册（全列座椅/转椅脚踏/行李架/遮阳帘/阅读灯/电茶炉/卫生间/商务座/餐车座位/咖啡机/司机室主副驾与风笛/感应门）----
  const seatMeshes = seats.pickMeshes
  picker.register(seatMeshes.cushion, {
    label: (i) => {
      const s = seats.seats[i ?? 0]
      if (!s) return '二等座'
      if (player.seated?.index === s.index) return `${s.label}（点击起身）`
      return `${s.label}${s.isWindow ? ' · 靠窗观景座' : ''}（点击入座）`
    },
    onInteract: (i) => {
      const s = seats.seats[i ?? 0]
      if (!s) return
      if (player.seated?.index === s.index) {
        player.standUp()
        engine.scenicHold = false
        return '已起身返回过道'
      }
      return sitAtSeat(s)
    },
    setHighlight: (i, on) => seats.setHighlight(i ?? 0, 'cushion', on),
  })
  picker.register(seatMeshes.back, {
    label: (i) => {
      const s = seats.seats[i ?? 0]
      return s ? `${s.label} 靠背（${Math.round(s.back.angleDeg)}° · 点击调节）` : '座椅靠背'
    },
    onInteract: (i) => {
      const s = seats.seats[i ?? 0]
      if (!s) return
      s.back.toggle()
      sound.playTrayClick()
      return `${s.label} 靠背 ${s.back.state === 'reclining' ? '后仰调节' : '恢复直立'}`
    },
    setHighlight: (i, on) => seats.setHighlight(i ?? 0, 'back', on),
  })
  picker.register(seatMeshes.tray, {
    label: (i) => {
      const s = seats.seats[i ?? 0]
      return s ? `${s.label} 背挂小桌板` : '小桌板'
    },
    onInteract: (i) => {
      const s = seats.seats[i ?? 0]
      if (!s) return
      s.tray.toggle()
      sound.playTrayClick()
      return s.tray.state === 'deploying' ? `${s.label} 背挂小桌板已展开` : `${s.label} 背挂小桌板已收起`
    },
    setHighlight: (i, on) => seats.setHighlight(i ?? 0, 'tray', on),
  })
  picker.register(seatMeshes.pedal, {
    label: (i) => {
      const bank = seats.banks[i ?? 0]
      return bank ? `${bank.label} 旋转脚踏（点击整排 180° 转向）` : '座椅旋转脚踏'
    },
    onInteract: (i) => {
      sound.playTrayClick()
      return seats.toggleBankRotation(i ?? 0)
    },
    setHighlight: (i, on) => seats.setHighlight(i ?? 0, 'pedal', on),
  })
  picker.register(interior.curtainMeshRef, {
    label: (i) => {
      const c = interior.curtains[i ?? 0]
      return c ? `${c.side === -1 ? '左舷' : '右舷'}车窗遮阳帘` : '遮阳帘'
    },
    onInteract: (i) => {
      const c = interior.curtains[i ?? 0]
      if (!c) return
      interior.toggleCurtain(c.index)
      return c.machine.state === 'lowering' ? '遮阳帘拉下' : '遮阳帘升起'
    },
  })
  picker.register(interior.lampDiscMeshRef, {
    label: (i) => {
      const l = interior.lamps[i ?? 0]
      return l ? `个人阅读射灯（${l.side === -1 ? '左' : '右'}侧）` : '阅读灯'
    },
    onInteract: (i) => {
      interior.toggleLamp(i ?? 0)
      sound.playTrayClick()
      const l = interior.lamps[i ?? 0]
      return l?.on ? '阅读射灯已开启' : '阅读射灯已关闭'
    },
  })
  picker.register(interior.luggageSlotMeshRef, {
    label: (i) => {
      const sl = interior.luggageSlots[i ?? 0]
      if (!sl) return '行李架空位'
      return sl.machine.state === 'stowed' ? `${sl.label}（点击取下行李箱）` : `${sl.label}（点击放上随身行李箱）`
    },
    onInteract: (i) => {
      sound.playLuggageThud()
      return interior.toggleLuggageSlot(i ?? 0)
    },
  })
  picker.register(interior.boilerMeshRef, {
    label: () => '98℃ 电茶炉（点击取杯接开水）',
    onInteract: () => {
      const msg = interior.boilerPress()
      if (interior.boiler.state === 'dispensing') sound.playBoilerPour()
      return msg
    },
  })
  picker.register(interior.wcDoorMeshRef, {
    label: () =>
      interior.wcDoor.open
        ? '卫生间推拉门（点击关闭）'
        : interior.isWcOccupied
          ? '卫生间推拉门（已反锁 · 点击解锁推开）'
          : '卫生间推拉门（点击推开进入）',
    onInteract: () => {
      sound.playDoorSound()
      return interior.toggleWcDoor()
    },
  })
  picker.register(interior.wcLockMeshRef, {
    label: () => {
      if (interior.isPlayerInsideWc(player.x, player.z)) {
        return interior.isWcOccupied
          ? '卫生间内侧门控开关（已反锁 · 点击解锁并开门）'
          : '卫生间内侧门控开关（点击关门并反锁）'
      }
      return interior.wcDoor.open
        ? '卫生间外侧门控开关（点击关门）'
        : '卫生间外侧门控开关（点击开门进入）'
    },
    onInteract: () => {
      if (interior.isPlayerInsideWc(player.x, player.z)) {
        sound.playTrayClick()
        sound.playDoorSound()
        return interior.toggleWcLock()
      }
      sound.playDoorSound()
      return interior.toggleWcDoor()
    },
  })
  picker.register(doors.panelMeshRef, {
    label: () => '通过台自动感应门',
    onInteract: (i) => {
      const d = doors.doorByInstance(i ?? 0)
      if (!d) return
      d.machine.toggle()
      sound.playDoorSound()
      return d.machine.state === 'opening' ? '感应门：开启' : '感应门：关闭'
    },
  })

  // 04 车商务座交互（坐垫/腿托入座与起身 + 靠背/香槟金扶手舱壳三档全平调节）
  const bizMeshes = businessCar.pickMeshes
  const handleBizSitOrStand = (i?: number): string | void => {
    const s = businessCar.seats[i ?? 0]
    if (!s) return
    const bizSeatIdx = 1000 + s.index
    if (player.seated?.index === bizSeatIdx) {
      player.standUp()
      engine.scenicHold = false
      return '已起身返回过道'
    }
    return sitAtBusinessSeat(s)
  }
  const bizSeatLabel = (i?: number): string => {
    const s = businessCar.seats[i ?? 0]
    if (!s) return '商务座'
    if (player.seated?.index === 1000 + s.index) return `${s.label}（点击起身）`
    return `${s.label}（${s.machine.stageLabel} · 点击入座）`
  }
  picker.register(bizMeshes.cushion, {
    label: bizSeatLabel,
    onInteract: handleBizSitOrStand,
    setHighlight: (i, on) => businessCar.setHighlight(i ?? 0, 'cushion', on),
  })
  picker.register(bizMeshes.legRest, {
    label: bizSeatLabel,
    onInteract: handleBizSitOrStand,
    setHighlight: (i, on) => businessCar.setHighlight(i ?? 0, 'legRest', on),
  })
  const handleBizCycle = (i?: number): string | void => {
    const s = businessCar.seats[i ?? 0]
    if (!s) return
    s.machine.cycle()
    sound.playTrayClick()
    return `${s.label} 已切换为：${s.machine.stageLabel}`
  }
  const bizCycleLabel = (i?: number): string => {
    const s = businessCar.seats[i ?? 0]
    return s ? `${s.label} 电动调节（当前：${s.machine.stageLabel} · 点击切换）` : '商务座调节'
  }
  picker.register(bizMeshes.back, {
    label: bizCycleLabel,
    onInteract: handleBizCycle,
    setHighlight: (i, on) => businessCar.setHighlight(i ?? 0, 'back', on),
  })
  picker.register(bizMeshes.pod, {
    label: bizCycleLabel,
    onInteract: handleBizCycle,
    setHighlight: (i, on) => businessCar.setHighlight(i ?? 0, 'pod', on),
  })

  // 06 车餐车吧台：意式咖啡机 + 6 把可入座高脚凳 + 8 个可入座软包卡座
  picker.register(cafeCar.coffeeMeshRef, {
    label: () => '吧台意式咖啡机（点击萃取现磨咖啡）',
    onInteract: () => {
      const msg = cafeCar.pressCoffee()
      if (cafeCar.coffeeMachine.state === 'dispensing') sound.playBoilerPour()
      return msg
    },
  })
  const cafePick = cafeCar.pickMeshes
  for (const part of ['stools', 'booths'] as const) {
    const mesh = part === 'stools' ? cafePick.stools : cafePick.booths
    picker.register(mesh, {
      label: (i) => {
        const s = cafeCar.seatByPart(part, i ?? 0)
        if (!s) return '餐车座位'
        if (player.seated?.index === 2000 + s.index) return `${s.label}（点击起身）`
        return `${s.label}（点击入座）`
      },
      onInteract: (i) => {
        const s = cafeCar.seatByPart(part, i ?? 0)
        if (!s) return
        if (player.seated?.index === 2000 + s.index) {
          player.standUp()
          engine.scenicHold = false
          return '已起身返回餐车过道'
        }
        return sitAtCustomSeat(s, 2000, '单指滑屏赏景，下方可一键点现磨咖啡')
      },
      setHighlight: (i, on) => cafeCar.setHighlight(part, i ?? 0, on),
    })
  }

  // 01 车司机室：主驾/添乘副驾气囊座椅入座 + 驾驶台金色风笛鸣笛按钮
  picker.register(driverCab.seatsMeshRef, {
    label: (i) => {
      const s = driverCab.seats[i ?? 0]
      if (!s) return '司机室座椅'
      if (player.seated?.index === 3000 + s.index) return `${s.label}（点击起身）`
      return `${s.label}（点击入座掌舵）`
    },
    onInteract: (i) => {
      const s = driverCab.seats[i ?? 0]
      if (!s) return
      if (player.seated?.index === 3000 + s.index) {
        player.standUp()
        engine.scenicHold = false
        return '已从驾驶席起身'
      }
      return sitAtCustomSeat(s, 3000, '正对前窗双轨枕木，下方可一键拉响风笛')
    },
    setHighlight: (i, on) => driverCab.setHighlight(i ?? 0, on),
  })
  picker.register(driverCab.hornMeshRef, {
    label: () => '复兴号双音风笛操纵钮（点击鸣笛）',
    onInteract: () => triggerHorn(),
  })

  // ---- 输入 ----
  const lookSens = 0.0032
  let joyVec = { x: 0, y: 0 }
  let touchActive = false
  const touchControls = new TouchControls(canvas, hud.joyEl, hud.knobEl, {
    onMove: (x, y) => {
      joyVec = { x, y }
      touchActive = true
    },
    onLook: (dx, dy) => {
      player.look(-dx * lookSens, -dy * lookSens)
      engine.noteActivity()
    },
    onTap: (x, y) => {
      touchActive = true
      const r = picker.interactAt(x, y, true)
      engine.noteActivity()
      if (r) {
        hud.showTarget(r.label)
        if (r.toast) hud.toast(r.toast)
      }
    },
    onActivity: () => {
      touchActive = true
      engine.noteActivity()
    },
  })
  touchControlsRef = touchControls

  const toggleFly = (): void => {
    if (player.seated) player.standUp()
    player.freeFly = !player.freeFly
    engine.scenicHold = false
    hud.toast(player.freeFly ? '自由飞行：开' : '自由飞行：关')
  }
  let cursorPos: { x: number; y: number } | null = null
  const desktopControls = new DesktopControls(
    canvas,
    {
      onLook: (dx, dy) => {
        player.look(-dx * lookSens, -dy * lookSens)
        engine.noteActivity()
      },
      onInteract: () => {
        const r =
          desktopControls.pointerLockBlocked && cursorPos
            ? picker.interactAt(cursorPos.x, cursorPos.y, false)
            : picker.interactCenter()
        if (r) {
          hud.showTarget(r.label)
          if (r.toast) hud.toast(r.toast)
        }
      },
      onInteractAt: (x, y) => {
        cursorPos = { x, y }
        const r = picker.interactAt(x, y, false)
        engine.noteActivity()
        if (r) {
          hud.showTarget(r.label)
          if (r.toast) hud.toast(r.toast)
        }
      },
      onCursorMove: (x, y) => {
        cursorPos = { x, y }
      },
      onPointerLockBlocked: () => {
        if (touch || touchActive) return
        picker.setHoverEnabled(!touch)
        resumeTip.classList.remove('show')
        hud.toast('预览沙盒模式：按住鼠标拖拽转视角 · 直接点击座椅/物件交互', 3200)
      },
      onToggleFly: toggleFly,
      onToggleDayNight: () => {
        dayNight.toggle()
        hud.toast(dayNight.mode === 'night' ? '切换到夜晚' : '切换到白天')
      },
      onMenu: () => {
        desktopControls.unlockCause = null
        hud.toggleMenu()
      },
      onActivity: () => engine.noteActivity(),
    },
    { enableMouse: !touch },
  )
  desktopControls.onImeKey = () => guard.report('ime', '检测到输入法组合键（kc229）：组合期间移动键不可用')

  const crosshair = document.createElement('div')
  crosshair.id = 'crosshair'
  crosshair.className = 'hud'
  document.getElementById('app')?.append(crosshair)
  crosshair.style.display = 'none'
  const resumeTip = document.createElement('div')
  resumeTipEl = resumeTip
  resumeTip.id = 'resume-tip'
  resumeTip.className = 'hud'
  resumeTip.textContent = '已暂停 · 点击继续乘车探索'
  resumeTip.addEventListener('click', () => {
    resumeTip.classList.remove('show')
    if (touch || touchActive) return
    safeRequestPointerLock(canvas, () => {
      desktopControls.pointerLockBlocked = true
      picker.setHoverEnabled(!touch)
    })
    engine.noteActivity()
  })
  document.getElementById('app')?.append(resumeTip)
  if (!touch) {
    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === canvas && !touchActive
      crosshair.style.display = locked ? 'block' : 'none'
      picker.setHoverEnabled(locked || (!touchActive && desktopControls.pointerLockBlocked))
      const showResume =
        !locked &&
        !touchActive &&
        player.seated === null &&
        !desktopControls.pointerLockBlocked &&
        desktopControls.active &&
        !hud.menuOpen
      resumeTip.classList.toggle('show', showResume)
      if (showResume && desktopControls.unlockCause === 'unexpected') {
        desktopControls.unlockCause = null
        guard.report('pointerlock', '指针锁定被意外释放（页面可见且聚焦，非失焦非 ESC）')
      }
    })
  }

  // ---- 自适应降档 ----
  const TIER_ORDER: Tier[] = ['high', 'mid', 'low']
  const applyTier = (t: Tier, notify: boolean, keepCurrentDpr = false): void => {
    quality = qualityForTier(t)
    engine.applyQuality(quality, { keepCurrentDpr })
    windowWorld.setLayers(quality.sceneryLayers)
    if (quality.shadows && quality.shadowMapSize > 0) {
      if (
        sun.shadow.mapSize.x !== quality.shadowMapSize ||
        sun.shadow.mapSize.y !== quality.shadowMapSize
      ) {
        sun.shadow.mapSize.set(quality.shadowMapSize, quality.shadowMapSize)
        if (sun.shadow.map) {
          sun.shadow.map.dispose()
          sun.shadow.map = null
        }
      }
    } else if (sun.shadow.map) {
      sun.shadow.map.dispose()
      sun.shadow.map = null
    }
    if (notify) hud.toast(`性能保护：已自动调至${t === 'low' ? '低' : '中'}档流畅画质`)
  }
  const governor = new AdaptiveGovernor(
    {
      getSettings: () => engine.quality,
      stepDownDpr: () => {
        if (engine.currentDpr <= 1.01) return false
        engine.setDpr(Math.max(1, engine.currentDpr - 0.25))
        return true
      },
      stepDownTier: () => {
        const i = TIER_ORDER.indexOf(engine.quality.tier)
        if (i < 0 || i >= TIER_ORDER.length - 1) return false
        applyTier(TIER_ORDER[i + 1] ?? 'low', true, true)
        return true
      },
    },
    () => qualityMode === 'auto',
  )

  // ---- 调试面板 ----
  const debugEnabled = new URLSearchParams(location.search).get('debug') === '1'
  const debugPanel = new DebugPanel(() => engine.stats, debugEnabled)
  if (debugEnabled) {
    ;(window as unknown as { __hsr?: unknown }).__hsr = {
      engine,
      player,
      world,
      dayNight,
      windowWorld,
      governor,
      seats,
    }
  }

  // ---- 主循环 ----
  updateBoot(100, '发车')
  await nextFrame()
  let swayT = 0
  let hoverTimer = 0
  const camDirTmp = new Vector3()

  // 出生姿态自检
  player.applyToCamera(camera)
  const spawnDir = camera.getWorldDirection(camDirTmp)
  if (Math.abs(spawnDir.y) > 0.02 || camera.up.y < 0.99) {
    // eslint-disable-next-line no-console -- 异常路径必须留痕
    console.error('[hsr-cabin] 出生姿态异常，已强制纠正', {
      dirY: spawnDir.y,
      upY: camera.up.y,
      pitch: player.pitch,
      yaw: player.yaw,
    })
    camera.up.set(0, 1, 0)
    camera.rotation.order = 'YXZ'
    camera.rotation.set(0, player.yaw, 0)
  }

  const frame = (dt: number): boolean => {
    let forward = joyVec.y
    let strafe = joyVec.x
    let run = false
    let lift = 0
    if (desktopControls.active) {
      const di = desktopControls.input()
      forward += di.forward
      strafe += di.strafe
      run = di.run
      lift = di.lift
    }
    if (touchActive && (joyVec.x !== 0 || joyVec.y !== 0)) run = joyVec.y > 0.92
    player.move({ forward, strafe, run, lift }, dt, world)
    engine.scenicHold = player.seated !== null

    // 自身座椅后仰进度（兼容二等座与商务座；餐车与司机室固定靠背为 0）
    let ownRecline = 0
    if (player.seated) {
      if (player.seated.index >= 1000 && player.seated.index < 2000) {
        ownRecline = businessCar.seats[player.seated.index - 1000]?.machine.progress ?? 0
      } else if (player.seated.index < 1000) {
        ownRecline = seats.seats[player.seated.index]?.back.progress ?? 0
      }
    }
    const seatTrans = player.updateSeatTransition(dt, ownRecline)

    // ---- 多车厢视线感知分块裁剪（从任意车厢望向相邻车厢均完整渲染不穿帮，且守住移动端 <60 Draw Calls 红线）----
    const lookDirZ = -Math.cos(player.yaw) * Math.cos(player.pitch)
    const cull = computeVisibleCarIndices(player.z, carChunks, 3.5, lookDirZ)
    for (let i = 0; i < carChunks.length; i++) {
      carChunks[i]!.group.visible = cull.visible[i] ?? false
    }
    cabin.liveryMesh.visible = player.freeFly
    businessCar.setCabVisible(driverCab.chunk.group.visible)
    businessCar.setDistantLod(player.z < 7.0 && !player.freeFly)
    const currentCar = carChunks[cull.currentIdx] ?? carChunks[1]!

    // 感应门探测
    let doorAnim = false
    doors.doors.forEach((d, i) => {
      const dist = Math.hypot(player.x, player.z - d.z)
      const inFrame = Math.abs(player.z - d.z) < 0.75 && Math.abs(player.x) < 0.7
      doors.sense(i, dist < 1.5, inFrame)
    })
    if (doors.update(dt)) doorAnim = true

    const seatsAnim = seats.update(dt)
    const interiorAnim = interior.update(dt, player.x, player.z)
    const bizAnim = businessCar.chunk.group.visible ? businessCar.update(dt) : false
    const cafeAnim = cafeCar.chunk.group.visible ? cafeCar.update(dt) : false
    dayNight.update(dt)
    const ch = dayNight.sample()
    windowWorld.update(dt, ch, player.z)
    if (driverCab.chunk.group.visible) {
      driverCab.updateDashboard(windowWorld.speedKmh, windowWorld.nextStation)
    }

    // ---- 24h 动态太阳角度、色温、PMREM 环境反射与隧道遮光联动 ----
    const T = windowWorld.tunnel.amount
    const curtainFactor = 1 + (interior.curtainOpenRatio() - 1) * 0.12
    const weatherSunDim = 1 - windowWorld.cloudAmount * 0.55 - windowWorld.rainAmount * 0.25
    hemi.intensity = ch.ambient * 2.15 * curtainFactor * (1 - T * 0.38) * (1 - windowWorld.rainAmount * 0.15)
    hemi.color.setRGB(
      0.88 + ch.skyHorizon[0] * 0.14,
      0.86 + ch.skyHorizon[1] * 0.14,
      0.84 + ch.skyHorizon[2] * 0.16,
    )

    const elev = Math.max(0.05, ch.sunElevation)
    const sunR = 38
    sun.position.set(
      Math.cos(elev) * Math.cos(ch.sunAzimuth) * sunR,
      Math.sin(elev) * sunR + 2,
      Math.cos(elev) * Math.sin(ch.sunAzimuth) * sunR,
    )
    sun.color.setRGB(ch.sunColor[0], ch.sunColor[1], ch.sunColor[2])
    sun.intensity = ch.sun * 1.55 * curtainFactor * Math.max(0.15, weatherSunDim) * (1 - T)
    sun.castShadow = quality.shadows && sun.intensity > 0.05

    scene.environmentIntensity = ch.envIntensity * (1 - T * 0.35)
    for (const p of points) p.intensity = ch.cabinPoint * 2.4 * (1 + T * 0.18)
    cabin.stripsMat.emissiveIntensity = ch.strips * 1.65 * (1 + T * 0.12)
    // 夜间过道地脚暖黄氛围引导灯带（夜晚或隧道自动亮起，白天隐藏省 1 Draw Call）
    const nightBoost = Math.max(ch.townLights, T)
    cabin.floorGuideMesh.visible = nightBoost > 0.08
    if (cabin.floorGuideMesh.visible) {
      cabin.floorGuideMat.emissiveIntensity = 0.25 + nightBoost * 1.35
    }
    cabin.screenMat.emissiveIntensity = ch.screen * 1.15
    cabin.glassMat.opacity = 0.09 + ch.glassReflect * 0.28 + windowWorld.rainAmount * 0.06

    // 小雨模式车窗斜向雨丝划痕动画（非雨天 visible=false = 0 Draw Call）
    const showRainGlass = windowWorld.rainAmount > 0.02 && T < 0.85
    cabin.rainGlassMesh.visible = showRainGlass
    if (showRainGlass) {
      cabin.rainGlassMat.opacity = windowWorld.rainAmount * 0.52 * (1 - T)
      const rMap = cabin.rainGlassMat.map
      if (rMap) {
        const streakSpeed = 0.45 + (windowWorld.speedKmh / 350) * 2.6
        rMap.offset.x = (rMap.offset.x + dt * streakSpeed) % 1
        rMap.offset.y = (rMap.offset.y + dt * (0.28 + streakSpeed * 0.12)) % 1
      }
    }

    // ---- 车内双端 LED 点阵屏实时遥测与平滑滚动 ----
    const stationStatus =
      windowWorld.journeyPhase === 'stopped'
        ? `已停靠：${windowWorld.currentStation}站`
        : windowWorld.journeyPhase === 'approaching'
          ? `即将到站：${windowWorld.nextStation}`
          : `下一站：${windowWorld.nextStation}`
    cabin.updateScreen({
      speedKmh: windowWorld.speedKmh,
      clockText: dayNight.clockText,
      stationText: stationStatus,
      biomeText: windowWorld.biomeLabel,
      wcOccupied: interior.isWcOccupied,
    })
    const scr = cabin.screenMat.map
    if (scr) scr.offset.x = (performance.now() * 0.000022) % 1

    // ---- 真实列车多谐波物理悬浮动态（随车速 0..350km/h 耦合 + 隧道湍流 + 700km/h 会车气动横摇）----
    const speedNorm = Math.max(0, Math.min(1, windowWorld.speedKmh / 350))
    const swayAmp = quality.sway * speedNorm * (1 + T * 1.9 + windowWorld.passingTrainPulse * 2.2)
    if (swayAmp > 0.001) swayT += dt * (0.65 + speedNorm * 0.55)
    const roll =
      swayAmp > 0.001
        ? (Math.sin(swayT * 1.45) * 0.0032 +
            Math.sin(swayT * 4.1) * 0.0009 +
            Math.sin(swayT * 11.3) * 0.0004 * windowWorld.passingTrainPulse) *
          swayAmp
        : 0
    player.applyToCamera(camera, roll)
    if (swayAmp > 0.001) {
      camera.position.y += (Math.sin(swayT * 2.15) * 0.0042 + Math.sin(swayT * 6.8) * 0.0011) * swayAmp
      camera.position.x += (Math.sin(swayT * 1.18) * 0.0034 + windowWorld.passingTrainPulse * Math.sin(swayT * 14) * 0.0022) * swayAmp
    }

    // ---- WebAudio 合成声景同步（含小雨敲窗声与双音风笛自动鸣响）----
    sound.update(
      windowWorld.speedKmh,
      T,
      windowWorld.passingTrainPulse,
      windowWorld.stationChimePulse,
      windowWorld.rainAmount,
      dt,
      windowWorld.departHornPulse,
    )

    // ---- 桌面悬停提示（节流：支持 Pointer Lock 中心准星与沙盒光标坐标双模式）----
    hoverTimer += dt
    if (hoverTimer > 0.12) {
      hoverTimer = 0
      const label =
        desktopControls.pointerLockBlocked && cursorPos
          ? picker.hoverAt(cursorPos.x, cursorPos.y)
          : picker.hover()
      if (label) hud.showTarget(label)
      if (debugEnabled) {
        const dir = camera.getWorldDirection(camDirTmp)
        engine.stats.cam =
          `up(${camera.up.x.toFixed(2)},${camera.up.y.toFixed(2)},${camera.up.z.toFixed(2)}) ` +
          `dir(${dir.x.toFixed(2)},${dir.y.toFixed(2)},${dir.z.toFixed(2)}) ` +
          `pitch ${((player.pitch * 180) / Math.PI).toFixed(0)}°`
      }
    }

    debugPanel.update()
    governor.onFrame(dt * 1000)
    touchControls.setSeated(player.seated !== null)
    let seatFeatureLabel: string | null = null
    if (player.seated) {
      if (player.seated.index >= 3000) {
        seatFeatureLabel = '拉响风笛'
      } else if (player.seated.index >= 2000) {
        seatFeatureLabel = '点杯咖啡'
      } else if (player.seated.index >= 1000) {
        const bs = businessCar.seats[player.seated.index - 1000]
        const stageShort = bs?.machine.stage === 2 ? '全平' : bs?.machine.stageLabel ?? '坐姿'
        seatFeatureLabel = `躺姿:${stageShort}`
      } else {
        const es = seats.seats[player.seated.index]
        seatFeatureLabel = es && es.row > 0 ? '小桌板' : '调靠背'
      }
    }
    hud.updateState({
      carLabel: `${currentCar.carNumber} ${currentCar.name}`,
      night: dayNight.isNight,
      autoTime: dayNight.autoCycle,
      fly: player.freeFly,
      demo: engine.demoMode,
      sound: sound.enabled,
      quality: qualityMode,
      weatherMode: windowWorld.weatherMode,
      biomeMode: windowWorld.biomeMode,
      seatedLabel: player.seated?.label ?? null,
      seatFeatureLabel,
      speedKmh: windowWorld.speedKmh,
      clockText: dayNight.clockText,
      periodLabel: dayNight.periodLabel,
      biomeLabel: windowWorld.biomeLabel,
      stationLabel: stationStatus,
      routeProgress: windowWorld.routeProgress,
      routeLegIndex: windowWorld.routeLegIndex,
    })

    return (
      player.moved ||
      seatTrans ||
      doorAnim ||
      seatsAnim ||
      interiorAnim ||
      bizAnim ||
      cafeAnim ||
      dayNight.isAnimating ||
      windowWorld.journeyPhase !== 'cruising' ||
      windowWorld.passingTrainPulse > 0.01 ||
      windowWorld.tunnel.phase === 'entering' ||
      windowWorld.tunnel.phase === 'exiting'
    )
  }

  engine.start(frame, (visible) => {
    sound.onVisibilityChange(visible)
    if (visible) engine.noteActivity()
  })
  document.getElementById('boot')?.classList.add('done')
  window.setTimeout(() => document.getElementById('boot')?.remove(), 600)
  hud.toast(
    touch
      ? '欢迎登乘 G102 次全列编组 · 可穿行司机室/商务座/二等座/餐车'
      : '欢迎登乘 G102 次全列编组 · 点击画面漫游全列，或点击菜单快速跳转',
    3400,
  )
}

function showGlError(err: unknown): void {
  const boot = document.getElementById('boot')
  boot?.remove()
  const glError = document.getElementById('gl-error')
  if (glError) {
    glError.classList.add('show')
    const detail = glError.querySelector('.detail')
    if (detail) detail.textContent = String(err)
    // 老旧内核 WebView / WebGL 不可用时绘制静态 Canvas2D 高铁车厢全景降级图
    const fb = document.getElementById('gl-fallback-canvas') as HTMLCanvasElement | null
    const ctx = fb?.getContext('2d')
    if (fb && ctx) {
      const w = fb.width
      const h = fb.height
      const sky = ctx.createLinearGradient(0, 0, 0, h * 0.65)
      sky.addColorStop(0, '#2a4a7a')
      sky.addColorStop(0.6, '#d88b5a')
      sky.addColorStop(1, '#f5c278')
      ctx.fillStyle = sky
      ctx.fillRect(0, 0, w, h)
      // 车厢透视顶棚与地板
      ctx.fillStyle = '#e8e4dc'
      ctx.beginPath()
      ctx.moveTo(0, 0)
      ctx.lineTo(w, 0)
      ctx.lineTo(w * 0.72, h * 0.34)
      ctx.lineTo(w * 0.28, h * 0.34)
      ctx.closePath()
      ctx.fill()
      ctx.fillStyle = '#38404a'
      ctx.beginPath()
      ctx.moveTo(0, h)
      ctx.lineTo(w, h)
      ctx.lineTo(w * 0.72, h * 0.68)
      ctx.lineTo(w * 0.28, h * 0.68)
      ctx.closePath()
      ctx.fill()
      // 顶部双灯带 + LED 信息屏
      ctx.fillStyle = '#fff5dc'
      ctx.fillRect(w * 0.34, h * 0.14, w * 0.32, 6)
      ctx.fillStyle = '#0c1524'
      ctx.fillRect(w * 0.35, h * 0.36, w * 0.3, 24)
      ctx.fillStyle = '#ffb538'
      ctx.font = 'bold 12px system-ui, sans-serif'
      ctx.textAlign = 'center'
      ctx.fillText('G102 次  350 km/h  静态降级视图', w * 0.5, h * 0.36 + 16)
    }
  }
}
