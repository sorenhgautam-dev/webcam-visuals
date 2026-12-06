import { AudioEngine } from '../audio/AudioEngine';
import { CameraManager } from '../camera/CameraManager';
import { probeCapabilities } from '../diagnostics/capabilities';
import { FaceTracker, type FaceEvent } from '../input/face';
import { GazeEstimator } from '../input/gaze';
import { HandCalibrator, loadHandCalibration, saveHandCalibration } from '../input/handCalibration';
import { handPoseLabel } from '../input/handPose';
import { HandTracker, type HandEvent, type HandState } from '../input/hands';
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
import { TrackingView, type Meter, type RowState, type TrackingGroup, type TrackingRow } from '../ui/TrackingView';
import type { VisionPacket } from '../vision/types';
import { VisionClient } from '../vision/VisionClient';
import { config } from './config';
import { FramePacer } from './FramePacer';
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
  private readonly tracking: TrackingView;
  private handCal: HandCalibrator | null = null;
  /** Latest body landmarks (tracking view only) and when they arrived. */
  private poseLandmarks: Float32Array | null = null;
  private poseAt = 0;
  /** Body skeleton toggle in the tracking view (B). */
  private bodyEnabled = true;
  private mode: Mode = 'intro';
  private pending: VisionPacket | null = null;
  private lastPacketAt = 0;
  private readonly handEvents: HandEvent[] = [];
  private readonly twoEvents: TwoHandEvent[] = [];
  private readonly faceEvents: FaceEvent[] = [];
  private readonly pointerSignals: PointerSignal[] = [];
  private readonly pacer = new FramePacer();
  private perfLogAt = 0;
  private hudAt = 0;
  private substeps = 0;
  private awakened = false;
  private cameraStartedAt = 0;
  private flags = { pinched: false, blinked: false, sawHands: false, handsMissingSince: 0, openedTracking: false };
  private uiHidden = false;
  private running = false;
  /** Test overrides from the URL: ?cpu forces the CPU vision delegate, ?dpr=<n> caps the pixel ratio. */
  private preferGpu = true;
  private dprCap = Infinity;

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
      tracking: () => this.toggleTracking(),
    });
    this.tracking = new TrackingView({
      close: () => this.toggleTracking(false),
      calibrateHands: () => this.startHandCalibration(),
      calibrateGaze: () => this.openCalibration(),
      resetHands: () => this.setHandCalibration(null),
      skipStep: () => this.handCal?.skip(),
      cancelCalibration: () => this.endHandCalibration(),
      toggleBody: () => this.toggleBody(),
    });
    this.hud.el.hidden = true;
    root.append(this.canvas, this.ui);
    this.ui.append(this.debug.marker, this.hud.el, this.debug.el, this.tracking.el, this.calibration.el, this.intro.el);
  }

  async start(): Promise<void> {
    const params = new URLSearchParams(location.search);
    const forceWebGL = params.has('webgl');
    this.preferGpu = !params.has('cpu');
    if (params.has('dpr')) this.dprCap = Number(params.get('dpr')) || Infinity;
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
    this.hands.setCalibration(loadHandCalibration());
    this.resize();
    window.addEventListener('resize', () => this.resize());
    window.addEventListener('keydown', (e) => this.onKey(e));
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.pacer.reset(performance.now());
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
    this.pacer.reset(performance.now());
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
      if (this.vision.status !== 'ready') await this.vision.init(this.preferGpu);
    } catch (err) {
      this.camera.stop();
      this.intro.setError(`Tracking could not start: ${err instanceof Error ? err.message : String(err)}. You can still use mouse mode.`);
      return;
    }
    this.mode = 'camera';
    this.cameraStartedAt = performance.now();
    this.enterExperience();
    this.hud.toast('Press T to see what is being tracked');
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
      if (this.vision.status !== 'ready') await this.vision.init(this.preferGpu);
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

  // ---- tracking view and hand calibration ------------------------------------------

  private toggleTracking(force?: boolean): void {
    const open = force ?? !this.tracking.visible;
    if (!open) this.endHandCalibration();
    this.tracking.toggle(open);
    // The body skeleton is for this view only: its model runs only while it is open.
    this.vision.setPose(open && this.bodyEnabled);
    if (!open) this.poseLandmarks = null;
    if (open) this.flags.openedTracking = true;
  }

  private toggleBody(): void {
    this.bodyEnabled = !this.bodyEnabled;
    this.tracking.setBodyEnabled(this.bodyEnabled);
    this.vision.setPose(this.tracking.visible && this.bodyEnabled);
    if (!this.bodyEnabled) this.poseLandmarks = null;
  }

  private startHandCalibration(): void {
    if (this.mode !== 'camera' || !this.camera.active) {
      this.hud.toast('Hand calibration needs the camera');
      return;
    }
    this.toggleTracking(true);
    const c = this.hands.calibration;
    this.handCal = new HandCalibrator({
      swapLabels: c?.swapLabels ?? config.hands.swapLabels,
      pinchEnter: c?.pinchEnter ?? config.hands.pinchEnter,
      pinchExit: c?.pinchExit ?? config.hands.pinchExit,
    });
    this.tracking.setCalibration(this.handCal.prompt);
  }

  private endHandCalibration(): void {
    this.handCal = null;
    this.tracking.setCalibration(null);
  }

  private setHandCalibration(c: ReturnType<typeof loadHandCalibration>): void {
    this.hands.setCalibration(c);
    saveHandCalibration(c);
    this.hud.toast(c ? 'Hands calibrated' : 'Hand calibration cleared');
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
    const dpr = Math.max(0.5, Math.min(window.devicePixelRatio || 1, maxDpr, this.dprCap) * (this.quality?.scale ?? 1));
    this.stage.resize(window.innerWidth, window.innerHeight, dpr);
  }

  private onKey(e: KeyboardEvent): void {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
    if (e.key === 'Escape') {
      if (this.calibration.active) this.calibration.close();
      else if (this.handCal) this.endHandCalibration();
      else if (this.tracking.visible) this.toggleTracking(false);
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
      t: () => this.toggleTracking(),
      b: () => {
        if (this.tracking.visible) this.toggleBody();
      },
      k: () => this.startHandCalibration(),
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
    // Skip every other callback on 120 Hz displays (see FramePacer).
    const interval = this.pacer.accept(now);
    if (interval === null) return;
    const dt = Math.min(Math.max(interval / 1000, 0), 0.1);
    try {
      this.step(now, dt);
    } catch (err) {
      console.error('[frame]', err);
    }
    if (!this.quality || this.tracking.visible) return;
    const tracking = this.mode === 'camera' && this.camera.active && this.vision.stats.received > 10;
    this.applyQuality(this.quality.sample(interval, dt, tracking ? this.vision.stats.inferenceMs : 0));
    if (import.meta.env.DEV && now - this.perfLogAt > 5000) {
      this.perfLogAt = now;
      this.logPerf();
    }
  }

  /** Dev only: one line of real numbers every 5 s, for diagnosing a live session from the terminal. */
  private logPerf(): void {
    const v = this.vision.stats;
    const live = this.mode === 'camera' && this.camera.active;
    const parts = [
      `render ${fmt(1000 / this.quality.frameMs, 0)} fps`,
      `dpr ${fmt(this.stage.dpr, 2)} (${this.stage.canvas.width}×${this.stage.canvas.height}, ${this.stage.tier}, scale ${fmt(this.quality.scale, 2)}${this.quality.lastReason ? `, last drop: ${this.quality.lastReason}` : ''})`,
      `mode ${this.mode}`,
    ];
    if (live) {
      parts.push(
        `camera ${this.camera.width}×${this.camera.height} @ ${fmt(this.camera.fps, 0)} fps`,
        `vision ${this.vision.delegate ?? '—'} ${fmt(v.rate, 1)}/s, infer ${fmt(v.inferenceMs, 0)} ms, latency ${fmt(v.latencyMs, 0)} ms, dropped ${v.dropped}, lost ${v.lost}`,
        `hands L ${fmt(this.hands.left.state.confidence, 1)} R ${fmt(this.hands.right.state.confidence, 1)}, face ${fmt(this.face.state.confidence, 1)}`,
      );
    }
    console.info(`[perf] ${parts.join(' · ')}`);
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
      if (packet.poseRan) {
        this.poseLandmarks = packet.pose?.landmarks ?? null;
        this.poseAt = now;
      } else if (now - this.poseAt > 500) {
        this.poseLandmarks = null;
      }
      if (this.handCal) {
        this.handCal.update(packet.hands, t, aspect);
        if (this.handCal.step === 'done' && this.handCal.result && this.hands.calibration !== this.handCal.result) {
          this.setHandCalibration(this.handCal.result);
        }
      }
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
    // The tracking view covers the screen: pause the organism's GPU work so
    // tracking gets the whole GPU and the readings reflect it.
    if (!this.tracking.visible) {
      this.stage.update(dt, this.engine.state, this.body, this.engine.materials);
      this.stage.render();
    }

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
    this.recordTrackingEvents(now);
    if (this.tracking.visible) {
      const cal = this.handCal;
      if (cal) this.tracking.setCalibration(cal.prompt);
      this.tracking.draw(
        {
          video: live ? this.camera.video : null,
          body: live && this.vision.poseStatus === 'on' ? this.poseLandmarks : null,
          hands: live
            ? [this.hands.left.state, this.hands.right.state]
                .filter((s) => s.present)
                .map((s) => ({ side: s.side, points: s.screenLandmarks, confidence: s.confidence, pose: handPoseLabel(s.screenLandmarks, s.pinching), pinching: s.pinching }))
            : [],
          face:
            live && this.face.state.present && this.face.state.landmarks
              ? { landmarks: this.face.state.landmarks, leftClosed: this.face.blink.leftClosed, rightClosed: this.face.blink.rightClosed, yaw: this.face.state.yaw, pitch: this.face.state.pitch }
              : null,
          reach: cal?.step === 'reach' ? null : this.hands.tuning.reach,
          trail: cal?.step === 'reach' ? cal.trail : null,
        },
        () => this.trackingGroups(),
        now,
      );
    }
    if (now - this.hudAt > 200) {
      this.hudAt = now;
      this.hud.update(this.hudModel(now));
    }
  }

  /** Light up the tracking view's gesture rows (recorded even while it is closed). */
  private recordTrackingEvents(now: number): void {
    const T = this.tracking;
    const side = (s: 'left' | 'right'): string => (s === 'left' ? 'left' : 'right');
    for (const e of this.handEvents) {
      if (e.type === 'pinch-start') {
        T.fire('pinch', `PINCH · ${side(e.side).toUpperCase()}`, now, side(e.side));
        if (e.fast) T.fire('fast-pinch', 'FAST PINCH', now, side(e.side));
      } else if (e.type === 'push') T.fire('push', 'PUSH', now, side(e.side));
      else if (e.type === 'flick') T.fire('flick', 'FLICK', now, side(e.side));
    }
    for (const e of this.twoEvents) {
      if (e.type === 'clap') T.fire('clap', 'CLAP', now);
      else T.fire('burst', 'BURST', now);
    }
    for (const e of this.faceEvents) {
      if (e.type === 'blink') T.fire('blink', 'BLINK', now, `${Math.round(e.durationMs)} ms`);
      else if (e.type === 'double-blink') T.fire('double-blink', 'DOUBLE BLINK', now);
      else if (e.type === 'long-blink') T.fire('long-blink', 'LONG BLINK', now);
      else if (e.type === 'wink') T.fire('wink', `WINK · ${e.side.toUpperCase()} EYE`, now, `${e.side} eye`);
      else if (e.type === 'jaw-pulse') T.fire('jaw-pulse', 'JAW PULSE', now);
    }
    for (const e of this.engine.events) {
      if (e.type === 'disintegrate') T.fire('disintegrate', 'DISINTEGRATE', now);
      else if (e.type === 'reconstruct') T.fire('reconstruct', 'REBUILD', now);
      else if (e.type === 'material') T.fire('material', e.name.toUpperCase(), now, e.name);
      else if (e.type === 'mood') T.fire('mood', e.value > 0.5 ? 'NIGHT' : 'STUDIO', now, e.value > 0.5 ? 'night' : 'studio');
    }
  }

  private trackingGroups(): TrackingGroup[] {
    const cam = this.camera;
    const v = this.vision.stats;
    const live = this.mode === 'camera' && cam.active;
    const L = this.hands.left.state;
    const R = this.hands.right.state;
    const F = this.face.state;
    const G = this.gaze.state;
    const T2 = this.two.state;
    const tun = this.hands.tuning;
    const pct = (x: number): string => `${Math.round(x * 100)}%`;
    const val = (key: string, label: string, value: string, state: RowState, meter?: Meter): TrackingRow => ({
      kind: 'value',
      key,
      label,
      value,
      state,
      meter,
    });
    const ev = (key: string, label: string, how: string): TrackingRow => ({ kind: 'event', key, label, how });
    const handRow = (s: HandState): TrackingRow => {
      const name = s.side === 'left' ? 'Left hand' : 'Right hand';
      if (!live) return val(`${s.side}-hand`, name, '—', 'off');
      if (!s.present) return val(`${s.side}-hand`, name, 'not in view', 'off');
      return val(`${s.side}-hand`, name, `${handPoseLabel(s.screenLandmarks, s.pinching)} · ${pct(s.confidence)}`, s.confidence > 0.6 ? 'ok' : 'warn', { value: s.confidence, min: 0, max: 1 });
    };
    const pinchRow = (s: HandState): TrackingRow => {
      const name = `Pinch ${s.side === 'left' ? 'L' : 'R'}`;
      if (!live || !s.present) return val(`${s.side}-pinch`, name, '—', 'off');
      return val(`${s.side}-pinch`, name, `${s.pinch.toFixed(2)}${s.pinching ? ' · pinching' : ''}`, 'ok', { value: s.pinch, min: 0, max: 1.4, marks: [tun.pinchEnter, tun.pinchExit] });
    };
    const camState: RowState = cam.status === 'active' ? 'ok' : cam.status === 'denied' || cam.status === 'error' || cam.status === 'unavailable' ? 'bad' : 'off';
    const trackState: RowState = !v.received ? 'off' : v.rate > 12 && v.inferenceMs < 80 ? 'ok' : v.rate > 6 ? 'warn' : 'bad';
    const delayState: RowState = !v.received ? 'off' : v.latencyMs < 100 ? 'ok' : v.latencyMs < 180 ? 'warn' : 'bad';
    const deg = (r: number): string => `${Math.round((r * 180) / Math.PI)}°`;
    const faceOn = live && F.present;
    const blink = config.blink;
    const hc = this.hands.calibration;
    const bodyRow = (): TrackingRow => {
      const ps = this.vision.poseStatus;
      if (!live) return val('body', 'Body', '—', 'off');
      if (!this.bodyEnabled) return val('body', 'Body', 'off · press B (gestures get full tracking speed)', 'off');
      if (ps === 'loading' || ps === 'off') return val('body', 'Body', 'loading body model…', 'warn');
      if (ps === 'error') return val('body', 'Body', `unavailable: ${this.vision.poseError ?? 'model failed to load'}`, 'bad');
      const B = this.poseLandmarks;
      if (!B) return val('body', 'Body', 'not in view', 'off');
      let n = 0;
      for (let i = 0; i < 33; i++) if ((B[i * 4 + 3] ?? 0) > 0.5) n++;
      return val('body', 'Body', `${n} of 33 points visible`, n >= 8 ? 'ok' : 'warn', { value: n, min: 0, max: 33 });
    };
    return [
      {
        title: 'System',
        rows: [
          val('camera', 'Camera', live ? `${cam.width}×${cam.height} · ${Math.round(cam.fps)} fps` : cam.status, camState),
          val('vision', 'Tracking speed', v.received ? `${this.vision.delegate ?? '—'} · ${v.rate.toFixed(0)} updates/s · ${v.inferenceMs.toFixed(0)} ms` : this.vision.status, trackState),
          val('delay', 'Delay', v.received ? `${v.latencyMs.toFixed(0)} ms camera → result` : '—', delayState),
          bodyRow(),
        ],
      },
      {
        title: 'Hands',
        rows: [
          handRow(L),
          handRow(R),
          pinchRow(L),
          pinchRow(R),
          val('roll', 'Wrist roll', live && (L.present || R.present) ? `L ${L.present ? deg(L.roll) : '—'} · R ${R.present ? deg(R.roll) : '—'}` : '—', live && (L.present || R.present) ? 'ok' : 'off'),
          ev('pinch', 'Pinch (grab)', 'Touch thumb and index'),
          ev('fast-pinch', 'Fast pinch', 'Snap thumb and index shut'),
          ev('push', 'Push', 'Open palm, push toward the camera'),
          ev('flick', 'Flick', 'Whip a hand sideways'),
        ],
      },
      {
        title: 'Two hands',
        rows: [
          val(
            'two',
            'Both hands',
            live && T2.active ? `expansion ${T2.expansion.toFixed(2)} · twist ${deg(T2.twist)}` : 'raise both hands',
            live && T2.active ? 'ok' : 'off',
            live && T2.active ? { value: T2.expansion, min: -0.8, max: 1.2, marks: [0] } : undefined,
          ),
          ev('clap', 'Clap', 'Bring both hands together fast'),
          ev('burst', 'Burst', 'Throw both hands apart fast'),
        ],
      },
      {
        title: 'Face',
        rows: [
          val('face', 'Face', !live ? '—' : F.present ? `detected · ${pct(F.confidence)}` : 'not in view', !live || !F.present ? 'off' : F.confidence > 0.6 ? 'ok' : 'warn'),
          val('eye-l', 'Left eye closed', faceOn ? F.closureLeft.toFixed(2) : '—', faceOn ? 'ok' : 'off', faceOn ? { value: F.closureLeft, min: 0, max: 1, marks: [blink.openThreshold, blink.closeThreshold] } : undefined),
          val('eye-r', 'Right eye closed', faceOn ? F.closureRight.toFixed(2) : '—', faceOn ? 'ok' : 'off', faceOn ? { value: F.closureRight, min: 0, max: 1, marks: [blink.openThreshold, blink.closeThreshold] } : undefined),
          val('jaw', 'Jaw open', faceOn ? F.jaw.toFixed(2) : '—', faceOn ? 'ok' : 'off', faceOn ? { value: F.jaw, min: 0, max: 1, marks: [config.face.jawPulseThreshold] } : undefined),
          val('brow', 'Brows', faceOn ? F.brow.toFixed(2) : '—', faceOn ? 'ok' : 'off', faceOn ? { value: F.brow, min: -1, max: 1, marks: [0] } : undefined),
          val('head', 'Head turn / nod / tilt', faceOn ? `${deg(F.yaw)} / ${deg(F.pitch)} / ${deg(F.roll)}` : '—', faceOn ? 'ok' : 'off'),
          ev('blink', 'Blink', 'Close both eyes briefly'),
          ev('double-blink', 'Double blink', 'Blink twice quickly'),
          ev('long-blink', 'Long blink', 'Close your eyes for about a second'),
          ev('wink', 'Wink', 'Close one eye'),
          ev('jaw-pulse', 'Jaw pulse', 'Open your mouth wide'),
        ],
      },
      {
        title: 'Gaze',
        rows: [
          val('gaze', 'Gaze', !live ? '—' : !G.valid ? 'no estimate' : `${G.calibrated ? 'calibrated' : 'uncalibrated'} · ${G.u.toFixed(2)}, ${G.v.toFixed(2)}`, !live || !G.valid ? 'off' : G.calibrated ? 'ok' : 'warn'),
          val('gaze-hold', 'Gaze hold', live && G.valid ? pct(G.holdness) : '—', live && G.valid ? 'ok' : 'off', live && G.valid ? { value: G.holdness, min: 0, max: 1, marks: [1] } : undefined),
        ],
      },
      {
        title: 'Combos and results',
        rows: [
          ev('disintegrate', 'Disintegrate', 'Blink, then burst both hands apart'),
          ev('reconstruct', 'Rebuild', 'Clap or long blink after disintegrating'),
          ev('material', 'Material change', 'Double blink'),
          ev('mood', 'Studio ↔ night', 'Long blink'),
        ],
      },
      {
        title: 'Calibration',
        rows: [
          val(
            'hand-cal',
            'Hands',
            hc ? `pinch ${hc.pinchEnter.toFixed(2)} / ${hc.pinchExit.toFixed(2)} · ${hc.reach ? 'reach set' : 'full frame'} · labels ${hc.swapLabels ? 'mirrored' : 'direct'}` : 'not calibrated · press K',
            hc ? 'ok' : 'warn',
          ),
          val('gaze-cal', 'Gaze', G.calibrated ? 'calibrated' : 'not calibrated · press C', G.calibrated ? 'ok' : 'warn'),
        ],
      },
    ];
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
    if (this.mode === 'camera' && !this.awakened) return 'Step into the camera’s view to wake it';
    if (this.engine.disintegrated) return 'Clap, or close your eyes for a moment, to rebuild it';
    if (this.mode === 'mouse') return 'Move to attract · drag to grab and stretch · scroll to expand · double-click for a shockwave';
    if (this.vision.status === 'loading') return 'Loading tracking models…';
    if (!live) return cam(this.camera.status);
    const handsNow = this.hands.left.state.present || this.hands.right.state.present;
    if (!handsNow && !this.face.state.present) return 'Step into the camera’s view';
    if (!handsNow && this.flags.handsMissingSince && now - this.flags.handsMissingSince > 2500) return 'Raise a hand: it leans toward you';
    if (!this.flags.openedTracking && !this.hands.calibration) return 'Press T to see exactly what is tracked, and K to calibrate your hands';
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
