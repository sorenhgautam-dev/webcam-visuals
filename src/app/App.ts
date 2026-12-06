import { AudioEngine } from '../audio/AudioEngine';
import { CameraManager } from '../camera/CameraManager';
import { probeCapabilities } from '../diagnostics/capabilities';
import { FaceTracker, type FaceEvent } from '../input/face';
import { GazeEstimator } from '../input/gaze';
import { HandTracker, type HandEvent } from '../input/hands';
import { PointerInput, type PointerSignal } from '../input/pointer';
import { TwoHandTracker, type TwoHandEvent } from '../input/twoHands';
import { InteractionEngine } from '../interaction/InteractionEngine';
import { Stage, QUALITY } from '../rendering/Stage';
import { BodySim } from '../simulation/BodySim';
import { Calibration } from '../ui/Calibration';
import { DebugPanel, type DebugSection } from '../ui/DebugPanel';
import { fmt, h } from '../ui/dom';
import { Hud, type HudModel } from '../ui/Hud';
import { Intro } from '../ui/Intro';
import type { VisionPacket } from '../vision/types';
import { VisionClient } from '../vision/VisionClient';
import { QualityManager, type QualityDecision } from './QualityManager';

// Wires everything together and runs the frame loop. Vision results arrive
// asynchronously from the worker; the loop consumes the newest one each frame,
// so rendering never waits on inference.

type Mode = 'intro' | 'camera' | 'mouse';
const DEG = 180 / Math.PI;

export class App {
  private readonly root: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ui: HTMLElement;
  private stage!: Stage;
  private readonly engine = new InteractionEngine();
  private readonly body = new BodySim();
  private readonly hands: HandTracker;
  private readonly two = new TwoHandTracker();
  private readonly face = new FaceTracker();
  private readonly gaze = new GazeEstimator();
  private pointer!: PointerInput;
  private readonly camera = new CameraManager();
  private readonly vision = new VisionClient();
  private readonly audio = new AudioEngine();
  private quality!: QualityManager;
  private readonly intro: Intro;
  private readonly hud: Hud;
  private readonly debug = new DebugPanel();
  private readonly calibration = new Calibration();
  private mode: Mode = 'intro';
  private pending: VisionPacket | null = null;
  private lastPacketAt = 0;
  private readonly handEvents: HandEvent[] = [];
  private readonly twoEvents: TwoHandEvent[] = [];
  private readonly faceEvents: FaceEvent[] = [];
  private readonly pointerSignals: PointerSignal[] = [];
  private last = 0;
  private hudAt = 0;
  private substeps = 0;
  private awakened = false;
  private cameraStartedAt = 0;
  private flags = { pinched: false, blinked: false, sawHands: false, handsMissingSince: 0 };
  private uiHidden = false;
  private running = false;

  constructor(root: HTMLElement) {
    this.root = root;
    this.canvas = h('canvas', { class: 'stage', 'aria-label': 'CHROME GOD: interactive liquid chrome' });
    this.ui = h('div', { class: 'ui' });
    this.hands = new HandTracker(() => this.stage.view);
    this.intro = new Intro({ onCamera: () => void this.startCamera(), onMouse: () => this.startMouse() });
    this.hud = new Hud({
      sound: () => void this.toggleSound(),
      calibrate: () => this.openCalibration(),
      debug: () => this.debug.toggle(),
      quality: () => this.applyQuality(this.quality.cycle()),
      reset: () => this.reset(),
      camera: () => void this.toggleCamera(),
      hide: () => this.toggleUi(),
      help: () => this.hud.toggleHelp(),
    });
    this.hud.el.hidden = true;
    root.append(this.canvas, this.ui);
    this.ui.append(this.debug.marker, this.hud.el, this.debug.el, this.calibration.el, this.intro.el);
  }

  async start(): Promise<void> {
    const params = new URLSearchParams(location.search);
    const forceWebGL = params.has('webgl');
    try {
      this.stage = await Stage.create(this.canvas, { forceWebGL, tier: 'high' });
    } catch (err) {
      if (forceWebGL) return this.fatal('WebGL2 could not start on this device.', err);
      console.warn('[stage] WebGPU path failed, retrying on WebGL2', err);
      try {
        this.stage = await Stage.create(this.canvas, { forceWebGL: true, tier: 'medium' });
      } catch (err2) {
        return this.fatal('Neither WebGPU nor WebGL2 could start. A recent desktop browser with hardware acceleration is required.', err2);
      }
    }
    const autoTier = this.stage.info.backend === 'WebGPU' ? 'high' : 'medium';
    this.quality = new QualityManager(autoTier);
    this.stage.applyQuality(autoTier);
    this.stage.onDeviceLost = (msg) => this.fatal(`The GPU stopped responding (${msg}).`, null, true);
    this.pointer = new PointerInput(this.canvas);
    this.gaze.load();
    this.resize();
    window.addEventListener('resize', () => this.resize());
    window.addEventListener('keydown', (e) => this.onKey(e));
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.last = performance.now();
    });
    this.camera.onFrame((video, captureTime) => {
      if (!document.hidden) this.vision.submit(video, captureTime);
    });
    this.vision.onResult = (packet) => {
      this.pending = packet;
    };
    probeCapabilities()
      .then((caps) => this.debug.setCapabilities(caps))
      .catch(() => undefined);
    document.body.dataset.backend = this.stage.info.backend;
    this.running = true;
    this.last = performance.now();
    requestAnimationFrame((t) => this.frame(t));
  }

  // ---- modes -----------------------------------------------------------------

  private async startCamera(): Promise<void> {
    this.intro.setBusy(true, 'Waiting for camera permission…');
    try {
      await this.camera.start();
    } catch {
      this.intro.setError(this.camera.error ?? 'The camera could not start.');
      return;
    }
    this.intro.setBusy(true, 'Loading the hand and face models (first time only takes a few seconds)…');
    try {
      if (this.vision.status !== 'ready') await this.vision.init(true);
    } catch (err) {
      this.camera.stop();
      this.intro.setError(`Tracking could not start: ${err instanceof Error ? err.message : String(err)}. You can still use mouse mode.`);
      return;
    }
    this.mode = 'camera';
    this.cameraStartedAt = performance.now();
    this.enterExperience();
  }

  private startMouse(): void {
    this.mode = 'mouse';
    this.enterExperience();
    this.awaken();
  }

  private enterExperience(): void {
    this.intro.hide();
    this.hud.el.hidden = false;
  }

  private awaken(): void {
    if (this.awakened) return;
    this.awakened = true;
    this.engine.awaken();
  }

  private async toggleCamera(): Promise<void> {
    if (this.camera.active) {
      this.camera.stop();
      this.vision.dispose();
      this.mode = 'mouse';
      this.hud.toast('Camera off · mouse mode');
      return;
    }
    try {
      await this.camera.start();
      if (this.vision.status !== 'ready') await this.vision.init(true);
      this.mode = 'camera';
      this.cameraStartedAt = performance.now();
      this.hud.toast('Camera on');
    } catch {
      this.hud.toast(this.camera.error ?? this.vision.error ?? 'Camera could not start');
    }
  }

  private async toggleSound(): Promise<void> {
    try {
      const on = await this.audio.toggle();
      this.hud.toast(on ? 'Sound on' : 'Sound off');
    } catch {
      this.hud.toast(`Sound unavailable: ${this.audio.error ?? 'unknown error'}`);
    }
  }

  private openCalibration(): void {
    if (this.mode !== 'camera' || !this.camera.active) {
      this.hud.toast('Gaze calibration needs the camera');
      return;
    }
    this.calibration.open(
      { features: () => this.face.state.features, blinking: () => this.face.blink.bothClosed },
      (model) => {
        this.gaze.setModel(model);
        this.gaze.save();
        this.hud.toast('Gaze calibrated');
      },
      () => {
        this.gaze.setModel(null);
        this.gaze.save();
        this.hud.toast('Calibration cleared');
      },
    );
  }

  private reset(): void {
    this.engine.reset();
    this.face.recenter();
    this.hud.toast('Reset · head pose re-centred');
  }

  private toggleUi(force?: boolean): void {
    this.uiHidden = force ?? !this.uiHidden;
    this.root.classList.toggle('ui-hidden', this.uiHidden);
    if (this.uiHidden) this.hud.toast('UI hidden · press H to show');
  }

  private applyQuality(d: QualityDecision): void {
    if (!d.changed) return;
    if (d.tier !== this.stage.tier) this.stage.applyQuality(d.tier);
    this.resize();
  }

  private resize(): void {
    if (!this.stage) return;
    const maxDpr = QUALITY[this.stage.tier].maxDpr;
    const dpr = Math.max(0.5, Math.min(window.devicePixelRatio || 1, maxDpr) * (this.quality?.scale ?? 1));
    this.stage.resize(window.innerWidth, window.innerHeight, dpr);
  }

  private onKey(e: KeyboardEvent): void {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
    if (e.key === 'Escape') {
      if (this.calibration.active) this.calibration.close();
      else if (this.hud.helpOpen) this.hud.toggleHelp(false);
      else if (this.debug.visible) this.debug.toggle(false);
      return;
    }
    if (this.mode === 'intro' || this.calibration.active) return;
    // Let focused buttons handle Space and Enter themselves.
    if ((e.key === ' ' || e.key === 'Enter') && target?.tagName === 'BUTTON') return;
    const k = e.key.toLowerCase();
    const actions: Record<string, () => void> = {
      ' ': () => this.engine.triggerShockwave(),
      m: () => this.engine.nextMaterial(),
      d: () => this.engine.toggleDisintegrate(),
      n: () => this.engine.toggleMood(),
      c: () => this.openCalibration(),
      g: () => this.debug.toggle(),
      q: () => this.applyQuality(this.quality.cycle()),
      s: () => void this.toggleSound(),
      v: () => void this.toggleCamera(),
      r: () => this.reset(),
      h: () => this.toggleUi(),
      '?': () => this.hud.toggleHelp(),
    };
    const fn = actions[k];
    if (fn) {
      e.preventDefault();
      fn();
    }
  }

  // ---- frame loop --------------------------------------------------------------

  private frame(now: number): void {
    if (!this.running) return;
    requestAnimationFrame((t) => this.frame(t));
    const interval = now - this.last;
    const dt = Math.min(Math.max(interval / 1000, 0), 0.1);
    this.last = now;
    try {
      this.step(now, dt);
    } catch (err) {
      console.error('[frame]', err);
    }
    if (this.quality) this.applyQuality(this.quality.sample(interval, dt));
  }

  private step(now: number, dt: number): void {
    this.handEvents.length = 0;
    this.twoEvents.length = 0;
    this.faceEvents.length = 0;
    this.pointerSignals.length = 0;
    const aspect = this.camera.width > 0 ? this.camera.width / Math.max(1, this.camera.height) : 4 / 3;

    const packet = this.pending;
    this.pending = null;
    if (packet) {
      const t = packet.captureTime;
      this.lastPacketAt = now;
      this.hands.update(packet.hands, t, aspect, this.handEvents);
      this.face.update(packet.face, t, aspect, this.faceEvents);
      this.two.update(this.hands.left.state, this.hands.right.state, t, this.twoEvents);
      this.gaze.update(this.face.state.features, this.face.state.confidence, this.face.blink.bothClosed, t);
    } else {
      // Compare against the capture clock, not wall time: packets arrive
      // latencyMs after capture, and the hold window is measured in capture time.
      this.hands.tick(now - this.vision.stats.latencyMs, this.handEvents);
      if (now - this.lastPacketAt > 300) {
        this.face.update(null, now, aspect, this.faceEvents);
        this.gaze.update(null, 0, false, now);
        this.two.update(this.hands.left.state, this.hands.right.state, now, this.twoEvents);
      }
    }

    this.pointer.update(now);
    this.pointer.drain(this.pointerSignals);
    const cameraLive = this.mode === 'camera' && this.camera.active;
    const pointerEnabled = this.mode !== 'intro' && (!cameraLive || this.pointer.state.active);

    // Awakening in camera mode: when the user first appears (or after a few seconds regardless).
    if (this.mode === 'camera' && !this.awakened) {
      const seen = this.face.state.present || this.hands.left.state.present || this.hands.right.state.present;
      if (seen || now - this.cameraStartedAt > 4000) this.awaken();
    }

    this.engine.update(dt, now, {
      left: this.hands.left.state,
      right: this.hands.right.state,
      two: this.two.state,
      face: this.face.state,
      gaze: this.gaze.state,
      pointer: this.pointer.state,
      pointerEnabled,
      view: this.stage.view,
      handEvents: this.handEvents,
      twoEvents: this.twoEvents,
      faceEvents: this.faceEvents,
      pointerSignals: this.pointerSignals,
    });
    this.substeps = this.body.step(dt, this.engine.state);
    this.stage.update(dt, this.engine.state, this.body, this.engine.materials);
    this.stage.render();

    this.audio.handle(this.engine.events);
    this.audio.update(this.engine.state);
    this.react(now);
    this.calibration.update(now);

    const live = cameraLive;
    this.debug.draw(
      {
        video: live ? this.camera.video : null,
        hands: live
          ? [this.hands.left.state, this.hands.right.state]
              .filter((s) => s.present)
              .map((s) => ({ points: s.screenLandmarks, side: s.side, confidence: s.confidence }))
          : [],
        face: live && this.face.state.present ? this.face.state.landmarks : null,
        gaze: live && this.gaze.state.valid ? this.gaze.state : null,
      },
      () => this.sections(),
      now,
    );
    if (now - this.hudAt > 200) {
      this.hudAt = now;
      this.hud.update(this.hudModel(now));
    }
  }

  /** UI reactions to engine events, plus the onboarding flags for guidance. */
  private react(now: number): void {
    for (const e of this.engine.events) {
      if (e.type === 'material') this.hud.toast(e.name);
      else if (e.type === 'disintegrate') this.hud.toast('Disintegrated · clap or long-blink to rebuild');
      else if (e.type === 'reconstruct') this.hud.toast('Reconstructing');
      else if (e.type === 'mood') this.hud.toast(e.value > 0.5 ? 'Night' : 'Studio');
      if (e.type === 'pinch' && e.side !== 'pointer') this.flags.pinched = true;
    }
    if (this.faceEvents.some((e) => e.type === 'blink')) this.flags.blinked = true;
    const handsNow = this.hands.left.state.present || this.hands.right.state.present;
    if (handsNow) {
      this.flags.sawHands = true;
      this.flags.handsMissingSince = 0;
    } else if (!this.flags.handsMissingSince) {
      this.flags.handsMissingSince = now;
    }
  }

  private hudModel(now: number): HudModel {
    const cam = this.camera;
    const live = this.mode === 'camera' && cam.active;
    let camera: string;
    if (this.mode === 'mouse') camera = cam.status === 'denied' ? 'denied · mouse' : 'mouse mode';
    else if (cam.status === 'active') camera = `live · ${Math.round(cam.fps)} fps`;
    else camera = cam.status;
    let gaze = '—';
    if (live) gaze = !this.face.state.present ? 'no face' : this.gaze.state.calibrated ? 'calibrated' : 'uncalibrated';
    return {
      camera,
      cameraOk: live || this.mode === 'mouse',
      left: live ? this.hands.left.state.confidence : null,
      right: live ? this.hands.right.state.confidence : null,
      face: live ? this.face.state.confidence : null,
      gaze,
      sound: this.audio.enabled,
      quality: this.quality.mode,
      cameraOn: cam.active,
      guidance: this.guidance(now, live),
    };
  }

  private guidance(now: number, live: boolean): string {
    if (this.engine.disintegrated) return 'Clap, or close your eyes for a moment, to rebuild it';
    if (this.mode === 'mouse') return 'Move to attract · drag to grab and stretch · scroll to expand · double-click for a shockwave';
    if (this.vision.status === 'loading') return 'Loading tracking models…';
    if (!live) return cam(this.camera.status);
    const handsNow = this.hands.left.state.present || this.hands.right.state.present;
    if (!handsNow && !this.face.state.present) return 'Step into the camera’s view';
    if (!handsNow && this.flags.handsMissingSince && now - this.flags.handsMissingSince > 2500) return 'Raise a hand: it leans toward you';
    if (handsNow && !this.flags.pinched) return 'Pinch thumb and index finger to grab the surface, then pull';
    if (!this.flags.blinked && this.face.state.present) return 'Blink deliberately to send a shockwave';
    if (!this.gaze.state.calibrated && now - this.cameraStartedAt > 30000) return 'Press C to calibrate your gaze for precise attraction';
    return '';
  }

  private sections(): DebugSection[] {
    const st = this.stage;
    const cam = this.camera;
    const v = this.vision.stats;
    const L = this.hands.left.state;
    const R = this.hands.right.state;
    const F = this.face.state;
    const G = this.gaze.state;
    const T = this.two.state;
    const S = this.engine.state;
    const live = this.mode === 'camera' && cam.active;
    const handRows = (name: string, s: typeof L): [string, string][] =>
      live && s.present
        ? [
            [`${name} confidence`, fmt(s.confidence)],
            [`${name} pinch`, `${fmt(s.pinch)}${s.pinching ? ' (grab)' : ''}`],
            [`${name} roll`, fmt(s.roll * DEG, 0, '°')],
            [`${name} depth`, fmt(s.depth)],
            [`${name} speed`, fmt(s.speed, 2, ' u/s')],
          ]
        : [[name, live ? 'not detected' : '—']];
    return [
      [
        'Render',
        [
          ['Backend', st.info.backend],
          ['Adapter', st.info.adapter],
          ['Frame interval', fmt(this.quality.frameMs, 1, ' ms')],
          ['FPS', fmt(1000 / this.quality.frameMs, 0)],
          ['Quality', `${this.quality.mode} → ${st.tier}`],
          ['Pixel ratio', fmt(st.dpr, 2)],
          ['Raymarch steps', String(QUALITY[st.tier].steps)],
          ['Particles drawn', `${st.particles.sprite.count} / ${st.info.particles}`],
          ['Fluid grid', `${st.info.fluidResolution}²`],
          ['Body substeps', String(this.substeps)],
        ],
      ],
      [
        'Camera',
        [
          ['Status', cam.status],
          ['Resolution', cam.width ? `${cam.width}×${cam.height}` : '—'],
          ['Camera FPS', cam.active ? fmt(cam.fps, 1) : '—'],
          ['Device', cam.label || '—'],
        ],
      ],
      [
        'Vision',
        [
          ['Status', this.vision.status],
          ['Delegate', this.vision.delegate ?? '—'],
          ['Results/s', v.received ? fmt(v.rate, 1) : '—'],
          ['Inference', v.received ? fmt(v.inferenceMs, 1, ' ms') : '—'],
          ['Capture→result', v.received ? fmt(v.latencyMs, 1, ' ms') : '—'],
          ['Dropped (busy)', String(v.dropped)],
          ['Lost', String(v.lost)],
        ],
      ],
      ['Hands', [...handRows('Left', L), ...handRows('Right', R), ['Two-hand', live && T.active ? `exp ${fmt(T.expansion)} · twist ${fmt(T.twist * DEG, 0, '°')} · shear ${fmt(T.shear)}` : '—']]],
      [
        'Face',
        live && F.present
          ? [
              ['Confidence', fmt(F.confidence)],
              ['Yaw / pitch / roll', `${fmt(F.yaw * DEG, 0)}° / ${fmt(F.pitch * DEG, 0)}° / ${fmt(F.roll * DEG, 0)}°`],
              ['Jaw', fmt(F.jaw)],
              ['Brows', fmt(F.brow)],
              ['Eye closure L / R', `${fmt(F.closureLeft)} / ${fmt(F.closureRight)}`],
            ]
          : [['Face', live ? 'not detected' : '—']],
      ],
      [
        'Gaze',
        live && G.valid
          ? [
              ['Point', `${fmt(G.u)} , ${fmt(G.v)}`],
              ['Confidence', fmt(G.confidence)],
              ['Calibrated', G.calibrated ? `yes · rms ${fmt((this.gaze.model?.rms ?? NaN) * 100, 0, '%')}` : 'no'],
              ['Hold', fmt(G.holdness)],
            ]
          : [['Gaze', live ? 'no estimate' : '—']],
      ],
      [
        'Organism',
        [
          ['Material', this.engine.materials.name],
          ['Dissolve', fmt(S.dissolve)],
          ['Energy / intensity', `${fmt(S.energy)} / ${fmt(S.intensity)}`],
          ['Expansion / twist', `${fmt(S.expansion)} / ${fmt(S.twist)}`],
          ['Mood', fmt(S.mood)],
          ['Extent', fmt(this.body.extent(), 2)],
        ],
      ],
      ['Audio', [['State', this.audio.ctx ? `${this.audio.ctx.state}${this.audio.enabled ? '' : ' (muted)'}` : 'off']]],
    ];
  }

  private fatal(message: string, err: unknown, reload = false): void {
    if (err) console.error(err);
    this.running = false;
    this.camera.stop();
    const box = h(
      'section',
      { class: 'fatal', role: 'alert' },
      h('h1', {}, 'CHROME GOD'),
      h('p', {}, message),
      err instanceof Error ? h('p', { class: 'fatal__detail' }, err.message) : null,
      reload ? h('button', { class: 'btn btn--primary', type: 'button', onclick: () => location.reload() }, 'Reload') : null,
    );
    this.ui.replaceChildren(box);
  }
}

function cam(status: string): string {
  switch (status) {
    case 'requesting':
      return 'Waiting for camera permission…';
    case 'denied':
      return 'Camera permission denied · mouse mode still works';
    case 'disconnected':
      return 'Camera disconnected · it will reconnect when available';
    default:
      return 'Camera is off · press V to turn it on';
  }
}
