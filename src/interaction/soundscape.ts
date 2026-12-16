/**
 * 零外部资产 WebAudio 程序化高铁车厢声景（PRD §11/§12：默认静音，用户一键开启）：
 * - 轮轨滚动与转向架空气弹簧低频底噪（随实时车速 0..350km/h 动态变频调幅，停站即静）
 * - 车厢空调微风与隧道混响滤波（进入隧道时低频共鸣增强）
 * - 对向动车 700km/h 交会气动多普勒呼啸声
 * - 进出站“叮—咚”柔和双音报站提示音
 * - 标签页切后台立即 suspend，保证后台 CPU 归零
 */

export class Soundscape {
  enabled = false
  private ctx: AudioContext | null = null
  private masterGain: GainNode | null = null
  private rumbleGain: GainNode | null = null
  private rumbleFilter: BiquadFilterNode | null = null
  private windGain: GainNode | null = null
  private windFilter: BiquadFilterNode | null = null
  private rainGain: GainNode | null = null
  private rainFilter: BiquadFilterNode | null = null
  private noiseBuffer: AudioBuffer | null = null
  private lastWhooshAt = 0

  toggle(): boolean {
    this.setEnabled(!this.enabled)
    return this.enabled
  }

  setEnabled(on: boolean): void {
    this.enabled = on
    if (on) {
      this.ensureGraph()
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume()
      }
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(0.85, this.ctx.currentTime, 0.15)
      }
    } else if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08)
    }
  }

  onVisibilityChange(visible: boolean): void {
    if (!this.ctx) return
    if (!visible) {
      void this.ctx.suspend()
    } else if (this.enabled && this.ctx.state === 'suspended') {
      void this.ctx.resume()
    }
  }

  private ensureGraph(): void {
    if (this.ctx) return
    const AudioCtor =
      window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtor) return

    const ctx = new AudioCtor()
    this.ctx = ctx

    // 生成 2 秒循环粉红/棕红平滑噪声缓冲
    const len = ctx.sampleRate * 2
    const buf = ctx.createBuffer(1, len, ctx.sampleRate)
    const data = buf.getChannelData(0)
    let b0 = 0
    let b1 = 0
    let b2 = 0
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1
      b0 = 0.997 * b0 + white * 0.029
      b1 = 0.985 * b1 + white * 0.032
      b2 = 0.95 * b2 + white * 0.048
      data[i] = Math.max(-0.95, Math.min(0.95, (b0 + b1 + b2 + white * 0.018) * 0.55))
    }
    // 首尾交叉淡化消除循环接缝爆音
    const fade = 1024
    for (let i = 0; i < fade; i++) {
      const k = i / fade
      const head = data[i] ?? 0
      const tail = data[len - fade + i] ?? 0
      data[len - fade + i] = tail * (1 - k) + head * k
    }
    this.noiseBuffer = buf

    const master = ctx.createGain()
    master.gain.value = 0.001
    master.connect(ctx.destination)
    this.masterGain = master

    // 1) 转向架轮轨低频滚动声道
    const src1 = ctx.createBufferSource()
    src1.buffer = buf
    src1.loop = true
    const f1 = ctx.createBiquadFilter()
    f1.type = 'lowpass'
    f1.frequency.value = 105
    f1.Q.value = 0.9
    const g1 = ctx.createGain()
    g1.gain.value = 0.18
    src1.connect(f1)
    f1.connect(g1)
    g1.connect(master)
    src1.start()
    this.rumbleFilter = f1
    this.rumbleGain = g1

    // 2) 车体气动风声 + 空调柔和白噪底声道
    const src2 = ctx.createBufferSource()
    src2.buffer = buf
    src2.loop = true
    const f2 = ctx.createBiquadFilter()
    f2.type = 'bandpass'
    f2.frequency.value = 340
    f2.Q.value = 0.75
    const g2 = ctx.createGain()
    g2.gain.value = 0.05
    src2.connect(f2)
    f2.connect(g2)
    g2.connect(master)
    src2.start()
    this.windFilter = f2
    this.windGain = g2

    // 3) 小雨敲打双层车窗细密雨声声道（晴天静音）
    const src3 = ctx.createBufferSource()
    src3.buffer = buf
    src3.loop = true
    const f3 = ctx.createBiquadFilter()
    f3.type = 'highpass'
    f3.frequency.value = 1450
    f3.Q.value = 0.65
    const g3 = ctx.createGain()
    g3.gain.value = 0.0001
    src3.connect(f3)
    f3.connect(g3)
    g3.connect(master)
    src3.start()
    this.rainFilter = f3
    this.rainGain = g3
  }

  /** 每帧同步车速、隧道深度、会车脉冲、报站钟声与小雨雨声。 */
  update(
    speedKmh: number,
    tunnelAmount: number,
    passingPulse: number,
    stationChime: boolean,
    rainAmount = 0,
  ): void {
    if (!this.enabled || !this.ctx || !this.rumbleGain || !this.rumbleFilter || !this.windGain || !this.windFilter) {
      return
    }
    const now = this.ctx.currentTime
    const spdNorm = Math.max(0, Math.min(1, speedKmh / 350))

    // 轮轨声随速度平方律平滑升降，隧道内低频共鸣略强
    const rumbleLevel = (0.012 + spdNorm * spdNorm * 0.24) * (1 + tunnelAmount * 0.45)
    const rumbleFreq = 62 + spdNorm * 72 + tunnelAmount * 26
    this.rumbleGain.gain.setTargetAtTime(rumbleLevel, now, 0.1)
    this.rumbleFilter.frequency.setTargetAtTime(rumbleFreq, now, 0.1)

    // 空调底噪常驻微音 + 高速气动声 + 隧道风压声
    const windLevel = 0.018 + spdNorm * 0.052 + tunnelAmount * 0.045
    const windFreq = 260 + spdNorm * 190 - tunnelAmount * 75
    this.windGain.gain.setTargetAtTime(windLevel, now, 0.1)
    this.windFilter.frequency.setTargetAtTime(Math.max(140, windFreq), now, 0.1)

    // 小雨打窗声（进隧道自动消音）
    if (this.rainGain && this.rainFilter) {
      const rLevel = rainAmount * (1 - tunnelAmount) * (0.045 + spdNorm * 0.05)
      this.rainGain.gain.setTargetAtTime(Math.max(0.0001, rLevel), now, 0.12)
      this.rainFilter.frequency.setTargetAtTime(1350 + spdNorm * 550, now, 0.15)
    }

    if (passingPulse > 0.85 && now - this.lastWhooshAt > 2.5) {
      this.lastWhooshAt = now
      this.playPassingWhoosh()
    }
    if (stationChime) {
      this.playStationChime()
    }
  }

  /** 对向高铁 700km/h 会车气动多普勒掠过声 */
  private playPassingWhoosh(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return
    const ctx = this.ctx
    const now = ctx.currentTime
    const src = ctx.createBufferSource()
    src.buffer = this.noiseBuffer
    src.loop = true

    const bp = ctx.createBiquadFilter()
    bp.type = 'bandpass'
    bp.Q.value = 1.4
    bp.frequency.setValueAtTime(760, now)
    bp.frequency.exponentialRampToValueAtTime(175, now + 0.48)

    const g = ctx.createGain()
    g.gain.setValueAtTime(0.001, now)
    g.gain.linearRampToValueAtTime(0.28, now + 0.09)
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.52)

    src.connect(bp)
    bp.connect(g)
    g.connect(this.masterGain)
    src.start(now)
    src.stop(now + 0.55)
  }

  /** 感应滑门气动开合声 */
  playDoorSound(): void {
    if (!this.enabled || !this.ctx || !this.masterGain || !this.noiseBuffer) return
    const ctx = this.ctx
    const now = ctx.currentTime
    const src = ctx.createBufferSource()
    src.buffer = this.noiseBuffer
    src.loop = true

    const bp = ctx.createBiquadFilter()
    bp.type = 'bandpass'
    bp.Q.value = 2.0
    bp.frequency.setValueAtTime(920, now)
    bp.frequency.exponentialRampToValueAtTime(420, now + 0.36)

    const g = ctx.createGain()
    g.gain.setValueAtTime(0.001, now)
    g.gain.linearRampToValueAtTime(0.08, now + 0.05)
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.4)

    src.connect(bp)
    bp.connect(g)
    g.connect(this.masterGain)
    src.start(now)
    src.stop(now + 0.42)
  }

  /** 电茶炉 / 咖啡机水流与蒸汽嘶声 */
  playBoilerPour(): void {
    if (!this.enabled || !this.ctx || !this.masterGain || !this.noiseBuffer) return
    const ctx = this.ctx
    const now = ctx.currentTime
    const src = ctx.createBufferSource()
    src.buffer = this.noiseBuffer
    src.loop = true

    const bp = ctx.createBiquadFilter()
    bp.type = 'bandpass'
    bp.Q.value = 1.6
    bp.frequency.setValueAtTime(1100, now)
    bp.frequency.linearRampToValueAtTime(1850, now + 1.4)

    const g = ctx.createGain()
    g.gain.setValueAtTime(0.001, now)
    g.gain.linearRampToValueAtTime(0.11, now + 0.15)
    g.gain.setValueAtTime(0.09, now + 1.1)
    g.gain.exponentialRampToValueAtTime(0.001, now + 1.6)

    src.connect(bp)
    bp.connect(g)
    g.connect(this.masterGain)
    src.start(now)
    src.stop(now + 1.65)
  }

  /** 小桌板/靠背旋转锁扣清脆咔嗒声 */
  playTrayClick(): void {
    if (!this.enabled || !this.ctx || !this.masterGain) return
    const ctx = this.ctx
    const now = ctx.currentTime
    const osc = ctx.createOscillator()
    osc.type = 'triangle'
    osc.frequency.setValueAtTime(520, now)
    osc.frequency.exponentialRampToValueAtTime(140, now + 0.045)
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.12, now)
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.05)
    osc.connect(g)
    g.connect(this.masterGain)
    osc.start(now)
    osc.stop(now + 0.055)
  }

  /** 行李箱放上行李架的沉稳轻响 */
  playLuggageThud(): void {
    if (!this.enabled || !this.ctx || !this.masterGain) return
    const ctx = this.ctx
    const now = ctx.currentTime
    const osc = ctx.createOscillator()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(135, now)
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.12)
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.16, now)
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.14)
    osc.connect(g)
    g.connect(this.masterGain)
    osc.start(now)
    osc.stop(now + 0.15)
  }

  /** 经典动车组柔和“叮—咚”报站双音提示 */
  playStationChime(): void {
    if (!this.enabled || !this.ctx || !this.masterGain) return
    const ctx = this.ctx
    const notes: [number, number, number][] = [
      [783.99, 0, 0.55], // G5 叮
      [659.25, 0.34, 0.75], // E5 咚
    ]
    for (const [freq, delay, dur] of notes) {
      const t0 = ctx.currentTime + delay
      const osc = ctx.createOscillator()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(freq, t0)
      const g = ctx.createGain()
      g.gain.setValueAtTime(0.001, t0)
      g.gain.linearRampToValueAtTime(0.14, t0 + 0.02)
      g.gain.exponentialRampToValueAtTime(0.0008, t0 + dur)
      osc.connect(g)
      g.connect(this.masterGain)
      osc.start(t0)
      osc.stop(t0 + dur + 0.05)
    }
  }

  dispose(): void {
    if (this.ctx) {
      void this.ctx.close()
      this.ctx = null
    }
  }
}
