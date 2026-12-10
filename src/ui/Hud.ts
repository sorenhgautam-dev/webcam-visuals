import { h } from './dom';

// Status, controls, guidance and toasts. Every status value shown comes from
// real tracker state; when a value doesn't exist the HUD says so.

export type QualityMode = 'auto' | 'high' | 'medium' | 'low';

export interface HudModel {
  camera: string;
  cameraOk: boolean;
  left: number | null;
  right: number | null;
  face: number | null;
  gaze: string;
  sound: boolean;
  quality: QualityMode;
  cameraOn: boolean;
  guidance: string;
}

export interface HudHandlers {
  sound: () => void;
  calibrate: () => void;
  debug: () => void;
  quality: () => void;
  reset: () => void;
  camera: () => void;
  hide: () => void;
  help: () => void;
  tracking: () => void;
}

const dot = (conf: number | null): string => (conf === null ? 'off' : conf > 0.6 ? 'on' : conf > 0.05 ? 'weak' : 'off');

export class Hud {
  readonly el: HTMLElement;
  private readonly chips: Record<'camera' | 'hands' | 'face' | 'gaze', HTMLElement>;
  private readonly handL: HTMLElement;
  private readonly handR: HTMLElement;
  private readonly buttons: Record<'sound' | 'quality' | 'camera', HTMLButtonElement>;
  private readonly guidance: HTMLElement;
  private readonly toasts: HTMLElement;
  private readonly help: HTMLElement;
  private last = '';

  constructor(handlers: HudHandlers) {
    const chip = (label: string): HTMLElement => h('span', { class: 'chip' }, h('span', { class: 'chip__label' }, label), h('span', { class: 'chip__value' }, '—'));
    this.handL = h('span', { class: 'dot', 'data-state': 'off', title: 'Left hand' }, 'L');
    this.handR = h('span', { class: 'dot', 'data-state': 'off', title: 'Right hand' }, 'R');
    const hands = h('span', { class: 'chip' }, h('span', { class: 'chip__label' }, 'Hands'), h('span', { class: 'chip__value' }, this.handL, this.handR));
    this.chips = { camera: chip('Camera'), hands, face: chip('Face'), gaze: chip('Gaze') };

    const btn = (label: string, key: string, onclick: () => void, extra: Record<string, string> = {}): HTMLButtonElement =>
      h('button', { class: 'ctl', type: 'button', onclick, 'aria-keyshortcuts': key, title: `${label} (${key})`, ...extra }, label, h('kbd', {}, key));
    this.buttons = {
      sound: btn('Sound off', 'S', handlers.sound, { 'aria-pressed': 'false' }),
      quality: btn('Quality: auto', 'Q', handlers.quality),
      camera: btn('Camera', 'V', handlers.camera),
    };
    this.guidance = h('p', { class: 'guidance', role: 'status', 'aria-live': 'polite' });
    this.toasts = h('div', { class: 'toasts', 'aria-live': 'polite' });
    this.help = h(
      'aside',
      { class: 'help', hidden: true, 'aria-label': 'Gestures and shortcuts' },
      h('h2', {}, 'Gestures'),
      h(
        'dl',
        {},
        ...[
          ['Move a hand', 'It leans toward your hand. The ring and dots on screen are your hand as the camera sees it'],
          ['Touch it with a fingertip', 'Dents and ripples the surface'],
          ['Pinch and pull', 'Grab and stretch the surface; release to let it snap back'],
          ['Pinch from across the screen', 'It reaches out toward your fingers; pull back to rip a droplet off'],
          ['Pinch and pull far', 'Tear off a droplet and carry it; let go to throw it, and it drifts back and merges'],
          ['Pinch a loose droplet', 'Pick it up again; drop it on the body to merge it'],
          ['Hold an open hand still', 'The ring fills up, then it comes over and follows your palm. Close your hand or flick to let it go'],
          ['Open hand, then a fast fist', 'Burst it into droplets that fly apart and come back'],
          ['Quick pinch', 'A sharp impulse'],
          ['Push palm forward', 'Shove the surface away'],
          ['Rotate your wrist', 'Twist it'],
          ['Two hands apart / together', 'Expand / compress'],
          ['Twist both hands', 'Spiral it'],
          ['Clap', 'Inward collapse; rebuilds it after disintegration'],
          ['Hands burst apart right after a blink', 'Disintegrate'],
          ['Hold your gaze', 'Crystal formation where you look (best after calibration)'],
          ['Blink / double blink / long blink', 'Shockwave / next metal / studio or night lighting'],
          ['Open your jaw', 'Energy'],
          ['Raise your brows', 'Intensity'],
          ['Turn / nod / tilt your head', 'Move the reflections, raise it, roll it'],
          ['Mouse', 'Move to attract, drag to grab (drag far to tear), wheel to expand, double-click for a shockwave'],
        ].flatMap(([k, v]) => [h('dt', {}, k!), h('dd', {}, v!)]),
      ),
      h('h2', {}, 'Keys'),
      h('p', { class: 'help__keys' }, 'T tracking view (B body skeleton, K calibrate hands) · C calibrate gaze · Space shockwave · F burst into droplets · M metal · D disintegrate · N night · G debug · Q quality · S sound · V camera · R reset · H hide UI · ? help'),
    );

    this.el = h(
      'div',
      { class: 'hud' },
      h('header', { class: 'hud__status' }, this.chips.camera, this.chips.hands, this.chips.face, this.chips.gaze),
      this.guidance,
      h(
        'nav',
        { class: 'hud__controls', 'aria-label': 'Controls' },
        this.buttons.sound,
        btn('Tracking', 'T', handlers.tracking),
        btn('Calibrate gaze', 'C', handlers.calibrate),
        btn('Debug', 'G', handlers.debug),
        this.buttons.quality,
        btn('Reset', 'R', handlers.reset),
        this.buttons.camera,
        btn('Hide UI', 'H', handlers.hide),
        btn('Help', '?', handlers.help),
      ),
      this.toasts,
      this.help,
    );
  }

  update(m: HudModel): void {
    const key = JSON.stringify(m);
    if (key === this.last) return;
    this.last = key;
    const set = (c: HTMLElement, text: string, ok: boolean): void => {
      const v = c.querySelector('.chip__value');
      if (v) v.textContent = text;
      c.dataset.ok = String(ok);
    };
    set(this.chips.camera, m.camera, m.cameraOk);
    this.handL.dataset.state = dot(m.left);
    this.handR.dataset.state = dot(m.right);
    set(this.chips.face, m.face === null ? '—' : m.face > 0.5 ? 'tracking' : 'searching', (m.face ?? 0) > 0.5);
    set(this.chips.gaze, m.gaze, m.gaze !== '—');
    this.buttons.sound.firstChild!.textContent = m.sound ? 'Sound on' : 'Sound off';
    this.buttons.sound.setAttribute('aria-pressed', String(m.sound));
    this.buttons.quality.firstChild!.textContent = `Quality: ${m.quality}`;
    this.buttons.camera.firstChild!.textContent = m.cameraOn ? 'Camera off' : 'Camera on';
    this.guidance.textContent = m.guidance;
  }

  toast(text: string): void {
    const t = h('div', { class: 'toast' }, text);
    this.toasts.append(t);
    setTimeout(() => t.classList.add('is-leaving'), 1800);
    setTimeout(() => t.remove(), 2300);
    while (this.toasts.childElementCount > 3) this.toasts.firstElementChild?.remove();
  }

  toggleHelp(force?: boolean): void {
    this.help.hidden = force === undefined ? !this.help.hidden : !force;
  }

  get helpOpen(): boolean {
    return !this.help.hidden;
  }
}
