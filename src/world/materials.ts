/**
 * 程序化贴图、PBR 共享材质与车厢 PMREM 环境反射贴图（PRD §1.2 纯程序化：零外部资产）。
 * - 贴图分辨率随画质档 textureScale 缩放
 * - 包含漫反射 + 凹凸/粗糙度通道，配合启动期一次性烘焙的 PMREM 室内环境光，运行期零额外开销
 */

import {
  CanvasTexture,
  EquirectangularReflectionMapping,
  LinearFilter,
  LinearMipmapLinearFilter,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PMREMGenerator,
  RepeatWrapping,
  SRGBColorSpace,
  type Texture,
  type WebGLRenderer,
} from 'three'

export interface MaterialLibrary {
  floor: MeshStandardMaterial
  ceiling: MeshStandardMaterial
  wallLower: MeshStandardMaterial
  wallUpper: MeshStandardMaterial
  pillar: MeshStandardMaterial
  glass: MeshStandardMaterial
  curtain: MeshStandardMaterial
  seatFabric: MeshStandardMaterial
  seatFrame: MeshStandardMaterial
  headrest: MeshStandardMaterial
  armrest: MeshStandardMaterial
  tray: MeshStandardMaterial
  metal: MeshStandardMaterial
  darkPanel: MeshStandardMaterial
  luggageRack: MeshStandardMaterial
  wood: MeshStandardMaterial
  mirror: MeshStandardMaterial
  safetyRed: MeshStandardMaterial
  porcelain: MeshStandardMaterial
  contactShadow: MeshBasicMaterial
  stripOn: MeshStandardMaterial // 顶板灯带（emissive 动态调）
  stripDim: MeshStandardMaterial
  livery: MeshStandardMaterial // 外侧金红飘带（致敬意象）
  dispose(): void
}

function makeCanvas(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(16, w)
  canvas.height = Math.max(16, h)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas2D 不可用')
  return { canvas, ctx }
}

function toTexture(canvas: HTMLCanvasElement, repeatX = 1, repeatY = 1, isColor = true): CanvasTexture {
  const tex = new CanvasTexture(canvas)
  tex.wrapS = RepeatWrapping
  tex.wrapT = RepeatWrapping
  tex.repeat.set(repeatX, repeatY)
  if (isColor) tex.colorSpace = SRGBColorSpace
  tex.anisotropy = 4
  tex.generateMipmaps = true
  tex.minFilter = LinearMipmapLinearFilter
  tex.magFilter = LinearFilter
  return tex
}

/** 噪点底（织物/地板/复合墙板通用） */
function noiseFill(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  base: string,
  speckles: string[],
  density: number,
): void {
  ctx.fillStyle = base
  ctx.fillRect(0, 0, w, h)
  const count = Math.min(24000, Math.round(w * h * density))
  for (let i = 0; i < count; i++) {
    ctx.fillStyle = speckles[i % speckles.length] ?? '#000'
    const x = (i * 73.13 + Math.sin(i) * 41.7) % w
    const y = (i * 37.91 + Math.cos(i * 1.3) * 53.3) % h
    ctx.fillRect((x + w) % w, (y + h) % h, 1 + (i % 2), 1 + ((i >> 1) % 2))
  }
}

/** 现代动车组二等座提花织物：深海蓝灰经纬编织 + 几何菱格金蓝细点阵 + 配套凹凸图 */
function fabricTextures(scale: number): { map: CanvasTexture; bump: CanvasTexture } {
  const s = Math.max(128, Math.round(256 * scale))
  const { canvas, ctx } = makeCanvas(s, s)
  noiseFill(ctx, s, s, '#2e4663', ['#253b55', '#375476', '#21354d', '#3e5d80'], 0.24)

  // 经纬编织细纹理
  ctx.strokeStyle = 'rgba(255,255,255,0.05)'
  ctx.lineWidth = 1
  for (let i = 0; i < s; i += 4) {
    ctx.beginPath()
    ctx.moveTo(0, i)
    ctx.lineTo(s, i)
    ctx.stroke()
  }
  ctx.strokeStyle = 'rgba(15,25,40,0.12)'
  for (let i = 0; i < s; i += 4) {
    ctx.beginPath()
    ctx.moveTo(i, 0)
    ctx.lineTo(i, s)
    ctx.stroke()
  }

  // 标志性几何水波/菱格提花点阵（香槟金 + 浅冰蓝微点）
  const step = Math.max(16, Math.round(s / 8))
  for (let gy = 0; gy < s; gy += step) {
    for (let gx = 0; gx < s; gx += step) {
      const cx = gx + step * 0.5
      const cy = gy + step * 0.5
      const d = step * 0.22
      ctx.fillStyle = 'rgba(135, 178, 224, 0.28)'
      ctx.fillRect(cx - 1.5, cy - d, 3, 3)
      ctx.fillRect(cx - 1.5, cy + d - 2, 3, 3)
      ctx.fillRect(cx - d, cy - 1.5, 3, 3)
      ctx.fillRect(cx + d - 2, cy - 1.5, 3, 3)
      ctx.fillStyle = 'rgba(218, 184, 118, 0.24)'
      ctx.fillRect(cx - 1.5, cy - 1.5, 3, 3)
    }
  }

  // 凹凸灰度图
  const { canvas: bc, ctx: bctx } = makeCanvas(s, s)
  bctx.fillStyle = '#808080'
  bctx.fillRect(0, 0, s, s)
  for (let y = 0; y < s; y += 4) {
    for (let x = 0; x < s; x += 4) {
      bctx.fillStyle = (x + y) % 8 === 0 ? '#a8a8a8' : '#5e5e5e'
      bctx.fillRect(x, y, 2, 2)
    }
  }

  return {
    map: toTexture(canvas, 3, 3, true),
    bump: toTexture(bc, 3, 3, false),
  }
}

/** 白色织物头枕巾：棉麻纹理 + 底部金色细织带压边 */
function headrestTexture(scale: number): CanvasTexture {
  const s = Math.max(64, Math.round(128 * scale))
  const { canvas, ctx } = makeCanvas(s, s)
  noiseFill(ctx, s, s, '#efece4', ['#e5e1d7', '#f6f4ee', '#ded9cd'], 0.2)
  ctx.strokeStyle = 'rgba(160,152,138,0.16)'
  ctx.lineWidth = 1
  for (let i = 0; i < s; i += 3) {
    ctx.beginPath()
    ctx.moveTo(0, i)
    ctx.lineTo(s, i)
    ctx.stroke()
  }
  // 压边装饰线
  ctx.fillStyle = '#c8a464'
  ctx.fillRect(0, Math.round(s * 0.84), s, Math.max(2, Math.round(s * 0.035)))
  ctx.fillStyle = '#365273'
  ctx.fillRect(0, Math.round(s * 0.89), s, Math.max(1, Math.round(s * 0.02)))
  return toTexture(canvas, 1, 1, true)
}

/** 石英砂防滑地板革：深蓝灰石英颗粒 + 耐磨微凹凸 */
function floorTextures(scale: number): { map: CanvasTexture; bump: CanvasTexture } {
  const s = Math.max(128, Math.round(256 * scale))
  const { canvas, ctx } = makeCanvas(s, s)
  noiseFill(ctx, s, s, '#3b424c', ['#313740', '#48515d', '#2b313a', '#5a6370', '#77808d'], 0.36)
  // 防滑微点阵
  ctx.fillStyle = 'rgba(210,220,230,0.07)'
  const step = Math.max(6, Math.round(s / 24))
  for (let y = 2; y < s; y += step) {
    for (let x = 2; x < s; x += step) {
      ctx.fillRect(x, y, 2, 2)
    }
  }
  const { canvas: bc, ctx: bctx } = makeCanvas(s, s)
  noiseFill(bctx, s, s, '#808080', ['#9e9e9e', '#666666', '#b0b0b0'], 0.28)
  return {
    map: toTexture(canvas, 6, 32, true),
    bump: toTexture(bc, 6, 32, false),
  }
}

/** 复合内饰墙板：温润暖米白微磨砂质感 */
function wallTexture(scale: number): CanvasTexture {
  const s = Math.max(64, Math.round(128 * scale))
  const { canvas, ctx } = makeCanvas(s, s)
  noiseFill(ctx, s, s, '#ebe7df', ['#e3ded4', '#f2efe8', '#dfd9ce'], 0.18)
  return toTexture(canvas, 4, 3, true)
}

/** 遮阳帘半透编织网布纹 */
function curtainTexture(scale: number): CanvasTexture {
  const s = Math.max(64, Math.round(128 * scale))
  const { canvas, ctx } = makeCanvas(s, s)
  ctx.fillStyle = '#d6d0c4'
  ctx.fillRect(0, 0, s, s)
  ctx.fillStyle = 'rgba(110,104,92,0.16)'
  for (let y = 0; y < s; y += 3) ctx.fillRect(0, y, s, 1)
  for (let x = 0; x < s; x += 4) ctx.fillRect(x, 0, 1, s)
  // 底部金属拉杆边条
  ctx.fillStyle = '#9aa0a8'
  ctx.fillRect(0, s - Math.max(4, Math.round(s * 0.05)), s, Math.max(4, Math.round(s * 0.05)))
  return toTexture(canvas, 1, 1, true)
}

/** 拉丝不锈钢 / 阳极氧化铝 */
function brushedTexture(scale: number): { map: CanvasTexture; rough: CanvasTexture } {
  const s = Math.max(64, Math.round(128 * scale))
  const { canvas, ctx } = makeCanvas(s, s)
  ctx.fillStyle = '#c8cdd3'
  ctx.fillRect(0, 0, s, s)
  const { canvas: rc, ctx: rctx } = makeCanvas(s, s)
  rctx.fillStyle = '#707070'
  rctx.fillRect(0, 0, s, s)
  for (let i = 0; i < s * 3; i++) {
    const y = (i * 19.3) % s
    const alpha = 0.03 + (i % 5) * 0.015
    ctx.strokeStyle = i % 2 === 0 ? `rgba(255,255,255,${alpha})` : `rgba(60,68,78,${alpha * 0.8})`
    ctx.beginPath()
    ctx.moveTo(0, y)
    ctx.lineTo(s, y)
    ctx.stroke()

    rctx.strokeStyle = i % 2 === 0 ? 'rgba(155,155,155,0.2)' : 'rgba(85,85,85,0.2)'
    rctx.beginPath()
    rctx.moveTo(0, y)
    rctx.lineTo(s, y)
    rctx.stroke()
  }
  return {
    map: toTexture(canvas, 1, 2, true),
    rough: toTexture(rc, 1, 2, false),
  }
}

/** 胡桃木/暖橡木饰面（洗手台包边、隔墙腰线装饰） */
function woodTexture(scale: number): CanvasTexture {
  const s = Math.max(64, Math.round(128 * scale))
  const { canvas, ctx } = makeCanvas(s, s)
  ctx.fillStyle = '#8b6543'
  ctx.fillRect(0, 0, s, s)
  const tones = ['rgba(62,40,22,0.22)', 'rgba(162,122,82,0.18)', 'rgba(48,30,16,0.15)']
  for (let i = 0; i < s * 2; i++) {
    const y = (i * 3.7) % s
    ctx.strokeStyle = tones[i % tones.length] ?? tones[0]!
    ctx.lineWidth = 1 + (i % 2)
    ctx.beginPath()
    ctx.moveTo(0, y)
    ctx.bezierCurveTo(s * 0.33, y + Math.sin(i) * 3, s * 0.66, y - Math.cos(i) * 3, s, y)
    ctx.stroke()
  }
  return toTexture(canvas, 2, 1, true)
}

/** 小桌板表面贴图：哑光浅暖灰面板 + 右上水杯限位圈 + 居中乘车指南微缩排版 */
function trayTexture(scale: number): CanvasTexture {
  const w = Math.max(128, Math.round(256 * scale))
  const h = Math.max(96, Math.round(192 * scale))
  const { canvas, ctx } = makeCanvas(w, h)
  noiseFill(ctx, w, h, '#dad7cf', ['#d1cec5', '#e2dfd8', '#cac6bc'], 0.14)

  // 内凹防滑边框线
  const pad = Math.round(w * 0.055)
  ctx.strokeStyle = 'rgba(90,94,100,0.35)'
  ctx.lineWidth = Math.max(1.5, w * 0.01)
  ctx.strokeRect(pad, pad, w - pad * 2, h - pad * 2)

  // 水杯凹槽圆环（右侧）
  const cx = w * 0.76
  const cy = h * 0.34
  const cr = w * 0.125
  const cupGrad = ctx.createRadialGradient(cx - 2, cy - 2, cr * 0.2, cx, cy, cr)
  cupGrad.addColorStop(0, '#c6c3ba')
  cupGrad.addColorStop(0.85, '#b5b2a8')
  cupGrad.addColorStop(1, '#e6e3dc')
  ctx.fillStyle = cupGrad
  ctx.beginPath()
  ctx.arc(cx, cy, cr, 0, Math.PI * 2)
  ctx.fill()
  ctx.strokeStyle = 'rgba(70,74,80,0.4)'
  ctx.lineWidth = 1.5
  ctx.stroke()

  // 左侧乘车安全/服务指南微缩贴签
  const sx = w * 0.12
  const sy = h * 0.22
  const sw = w * 0.44
  const sh = h * 0.54
  ctx.fillStyle = '#f4f2ec'
  ctx.fillRect(sx, sy, sw, sh)
  ctx.fillStyle = '#2d4b73'
  ctx.fillRect(sx, sy, sw, sh * 0.18)
  ctx.fillStyle = '#c8a15a'
  ctx.fillRect(sx, sy + sh * 0.18, sw, Math.max(1.5, sh * 0.04))
  ctx.fillStyle = 'rgba(60,70,82,0.45)'
  for (let line = 0; line < 5; line++) {
    ctx.fillRect(sx + sw * 0.1, sy + sh * (0.32 + line * 0.12), sw * (line === 4 ? 0.55 : 0.8), Math.max(1.5, sh * 0.045))
  }
  return toTexture(canvas, 1, 1, true)
}

/** 贴地软阴影贴图（零 Shadow Pass 成本实现座椅/行李/柜体柔和落地接触阴影） */
function contactShadowTexture(): CanvasTexture {
  const s = 128
  const { canvas, ctx } = makeCanvas(s, s)
  ctx.clearRect(0, 0, s, s)
  const g = ctx.createRadialGradient(s / 2, s / 2, s * 0.08, s / 2, s / 2, s * 0.5)
  g.addColorStop(0, 'rgba(10, 14, 20, 0.58)')
  g.addColorStop(0.55, 'rgba(10, 14, 20, 0.32)')
  g.addColorStop(1, 'rgba(10, 14, 20, 0)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, s, s)
  const tex = new CanvasTexture(canvas)
  tex.colorSpace = SRGBColorSpace
  tex.minFilter = LinearFilter
  tex.magFilter = LinearFilter
  return tex
}

/** 外侧金红飘带（中国标准动车组风格致敬意象，无官方标识） */
function liveryTexture(): CanvasTexture {
  const { canvas, ctx } = makeCanvas(64, 128)
  ctx.fillStyle = '#eceae4'
  ctx.fillRect(0, 0, 64, 128)
  const grad = ctx.createLinearGradient(0, 0, 64, 0)
  grad.addColorStop(0, '#d4ac63')
  grad.addColorStop(0.5, '#c97e35')
  grad.addColorStop(1, '#b51d23')
  ctx.fillStyle = grad
  ctx.fillRect(0, 38, 64, 28)
  ctx.fillStyle = '#b51d23'
  ctx.fillRect(0, 70, 64, 7)
  ctx.fillStyle = '#242930'
  ctx.fillRect(0, 26, 64, 8)
  return toTexture(canvas, 1, 1, true)
}

/**
 * 启动期一次性生成车厢室内 PMREM 环境反射贴图（运行期 0 Draw Call）。
 * 模拟顶部双暖白灯带、两侧车窗柔和天光、深色防滑地面漫反射，彻底消除金属与玻璃的“塑料死黑感”。
 */
export function buildCabinEnvironment(renderer: WebGLRenderer): { envMap: Texture; dispose(): void } {
  const w = 256
  const h = 128
  const { canvas, ctx } = makeCanvas(w, h)

  // 垂直环境底色渐变：顶棚暖白 → 腰线天光 → 地面深灰反弹
  const bg = ctx.createLinearGradient(0, 0, 0, h)
  bg.addColorStop(0, '#e8e2d5')
  bg.addColorStop(0.24, '#f5ebd8')
  bg.addColorStop(0.48, '#d8e4f0')
  bg.addColorStop(0.56, '#9aa6b2')
  bg.addColorStop(0.78, '#464e58')
  bg.addColorStop(1, '#2c323a')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, w, h)

  // 顶部两条贯穿暖白 LED 灯带高光（赋予金属拉丝与圆角边缘锐利高光条）
  ctx.fillStyle = '#fff8ea'
  ctx.fillRect(0, 12, w, 7)
  ctx.fillRect(0, 24, w, 5)

  // 左右两侧车窗高亮度天光块
  const winGlow = (cx: number): void => {
    const g = ctx.createRadialGradient(cx, h * 0.45, 4, cx, h * 0.45, 34)
    g.addColorStop(0, 'rgba(245, 250, 255, 0.95)')
    g.addColorStop(0.6, 'rgba(200, 224, 248, 0.55)')
    g.addColorStop(1, 'rgba(200, 224, 248, 0)')
    ctx.fillStyle = g
    ctx.fillRect(cx - 38, h * 0.2, 76, h * 0.5)
  }
  winGlow(w * 0.25)
  winGlow(w * 0.75)

  const equirect = new CanvasTexture(canvas)
  equirect.mapping = EquirectangularReflectionMapping
  equirect.colorSpace = SRGBColorSpace

  const pmrem = new PMREMGenerator(renderer)
  pmrem.compileEquirectangularShader()
  const rt = pmrem.fromEquirectangular(equirect)
  equirect.dispose()
  pmrem.dispose()

  return {
    envMap: rt.texture,
    dispose(): void {
      rt.dispose()
    },
  }
}

export function buildMaterials(textureScale: number): MaterialLibrary {
  const fabric = fabricTextures(textureScale)
  const floor = floorTextures(textureScale)
  const wallTex = wallTexture(textureScale)
  const wall2 = wallTex.clone()
  wall2.needsUpdate = true
  const headrestTex = headrestTexture(textureScale)
  const curtainTex = curtainTexture(textureScale)
  const brushed = brushedTexture(textureScale)
  const woodTex = woodTexture(textureScale)
  const trayTex = trayTexture(textureScale)
  const shadowTex = contactShadowTexture()
  const liveryTex = liveryTexture()

  const extraTextures: CanvasTexture[] = [fabric.bump, floor.bump, brushed.rough]

  const mats = {
    floor: new MeshStandardMaterial({
      map: floor.map,
      bumpMap: floor.bump,
      bumpScale: 0.004,
      roughness: 0.84,
      metalness: 0.05,
      vertexColors: true,
    }),
    ceiling: new MeshStandardMaterial({
      map: wall2,
      color: 0xf5f2eb,
      roughness: 0.78,
      metalness: 0.04,
      vertexColors: true,
    }),
    wallLower: new MeshStandardMaterial({
      map: wallTex,
      color: 0xd8d3c8,
      roughness: 0.72,
      metalness: 0.04,
      vertexColors: true,
    }),
    wallUpper: new MeshStandardMaterial({
      map: wallTex,
      color: 0xebe7de,
      roughness: 0.68,
      metalness: 0.04,
      vertexColors: true,
    }),
    pillar: new MeshStandardMaterial({
      map: wallTex,
      color: 0xe3ded3,
      roughness: 0.62,
      metalness: 0.06,
      vertexColors: true,
    }),
    glass: new MeshStandardMaterial({
      color: 0xaad0dc,
      transparent: true,
      opacity: 0.18,
      roughness: 0.05,
      metalness: 0.25,
      envMapIntensity: 1.4,
      depthWrite: false,
    }),
    curtain: new MeshStandardMaterial({
      map: curtainTex,
      color: 0xdfd9cd,
      roughness: 0.86,
      metalness: 0.02,
      side: 2,
    }),
    seatFabric: new MeshStandardMaterial({
      map: fabric.map,
      bumpMap: fabric.bump,
      bumpScale: 0.007,
      roughness: 0.88,
      metalness: 0.02,
    }),
    seatFrame: new MeshStandardMaterial({
      color: 0x2f353d,
      roughness: 0.45,
      metalness: 0.55,
    }),
    headrest: new MeshStandardMaterial({
      map: headrestTex,
      roughness: 0.85,
      metalness: 0,
    }),
    armrest: new MeshStandardMaterial({
      map: brushed.map,
      roughnessMap: brushed.rough,
      color: 0xb4bcc6,
      roughness: 0.32,
      metalness: 0.82,
    }),
    tray: new MeshStandardMaterial({
      map: trayTex,
      roughness: 0.48,
      metalness: 0.08,
    }),
    metal: new MeshStandardMaterial({
      map: brushed.map,
      roughnessMap: brushed.rough,
      color: 0xd4d9df,
      roughness: 0.28,
      metalness: 0.88,
      envMapIntensity: 1.15,
    }),
    darkPanel: new MeshStandardMaterial({
      color: 0x22262c,
      roughness: 0.52,
      metalness: 0.22,
    }),
    luggageRack: new MeshStandardMaterial({
      map: brushed.map,
      color: 0xc2c8d0,
      roughness: 0.36,
      metalness: 0.72,
    }),
    wood: new MeshStandardMaterial({
      map: woodTex,
      roughness: 0.52,
      metalness: 0.06,
    }),
    mirror: new MeshStandardMaterial({
      color: 0xeef4fa,
      roughness: 0.03,
      metalness: 0.96,
      envMapIntensity: 1.6,
    }),
    safetyRed: new MeshStandardMaterial({
      color: 0xc81e24,
      roughness: 0.32,
      metalness: 0.25,
    }),
    porcelain: new MeshStandardMaterial({
      color: 0xf7f6f2,
      roughness: 0.16,
      metalness: 0.06,
    }),
    contactShadow: new MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
    stripOn: new MeshStandardMaterial({
      color: 0xfff6e5,
      emissive: 0xffdfad,
      emissiveIntensity: 1.1,
      roughness: 0.32,
      vertexColors: true,
    }),
    stripDim: new MeshStandardMaterial({
      color: 0xe2ddd0,
      emissive: 0x9c8b6e,
      emissiveIntensity: 0.55,
      roughness: 0.42,
    }),
    livery: new MeshStandardMaterial({
      map: liveryTex,
      roughness: 0.3,
      metalness: 0.35,
    }),
  }

  return {
    ...mats,
    dispose(): void {
      for (const t of extraTextures) t.dispose()
      for (const m of Object.values(mats)) {
        m.map?.dispose()
        m.dispose()
      }
    },
  } as MaterialLibrary
}
