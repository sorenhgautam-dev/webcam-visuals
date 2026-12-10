import { h } from './dom';

// First screen. Nothing is requested until the user chooses: the camera only
// starts on "Turn on camera", and the mouse needs no permission at all.
//
// Laid out like a gallery wall label in the bottom corner, so the middle of the
// screen stays empty: that's where the blob forms. The wordmark is chrome, and
// its highlight follows the pointer like a reflection.

export interface IntroHandlers {
  onCamera: () => void;
  onMouse: () => void;
}

/** What to try first. The help screen (?) has the full list. */
const MOVES: Array<[string, string]> = [
  ['Pinch and pull', 'stretches it'],
  ['Pull further', 'tears a droplet off'],
  ['Hold an open hand still', 'it comes to you'],
  ['Open hand, then a fist', 'bursts it'],
  ['Blink', 'sends a shockwave'],
];

export class Intro {
  readonly el: HTMLElement;
  private readonly status: HTMLElement;
  private readonly cameraBtn: HTMLButtonElement;
  private readonly mark: HTMLElement;
  private pending = 0;
  private px = 0;
  private py = 0;

  constructor(handlers: IntroHandlers) {
    this.status = h('p', { class: 'intro__status', role: 'status', 'aria-live': 'polite' });
    this.cameraBtn = h('button', { class: 'intro__camera', type: 'button', onclick: () => handlers.onCamera() }, 'Turn on camera');
    this.mark = h('h1', { id: 'intro-title', class: 'intro__mark' }, h('span', {}, 'CHROME'), ' ', h('span', {}, 'GOD'));
    const moves = h('dl', { class: 'intro__moves' });
    for (const [move, result] of MOVES) moves.append(h('dt', {}, move), h('dd', {}, result));

    this.el = h(
      'section',
      { class: 'intro', 'aria-labelledby': 'intro-title', onpointermove: ((e: PointerEvent) => this.reflect(e)) as EventListener },
      h(
        'div',
        { class: 'intro__label' },
        h(
          'div',
          { class: 'intro__main' },
          this.mark,
          h('p', { class: 'intro__lede' }, 'A blob of liquid chrome that does what your hands tell it to.'),
          h(
            'div',
            { class: 'intro__actions' },
            this.cameraBtn,
            h('button', { class: 'intro__mouse', type: 'button', onclick: () => handlers.onMouse() }, 'Use the mouse'),
          ),
          this.status,
        ),
        h(
          'div',
          { class: 'intro__side' },
          moves,
          h('p', { class: 'intro__note' }, 'Press ? once it’s running to see every move.'),
          h('p', { class: 'intro__note' }, 'Tracking runs on this computer. Video never leaves this tab.'),
        ),
      ),
    );
  }

  /** Move the wordmark's highlight toward the pointer, once per frame at most. */
  private reflect(e: PointerEvent): void {
    this.px = e.clientX;
    this.py = e.clientY;
    if (this.pending) return;
    this.pending = requestAnimationFrame(() => {
      this.pending = 0;
      const r = this.mark.getBoundingClientRect();
      if (r.width === 0) return;
      const x = Math.min(Math.max(((this.px - r.left) / r.width) * 100, -30), 130);
      const y = Math.min(Math.max(this.py / window.innerHeight, 0), 1);
      this.mark.style.setProperty('--hx', `${x.toFixed(1)}%`);
      this.mark.style.setProperty('--band', `${(30 + y * 40).toFixed(1)}%`);
    });
  }

  setBusy(busy: boolean, text = ''): void {
    this.cameraBtn.disabled = busy;
    this.status.textContent = text;
    this.status.classList.remove('intro__status--error');
  }

  setError(text: string): void {
    this.cameraBtn.disabled = false;
    this.cameraBtn.textContent = 'Try the camera again';
    this.status.textContent = text;
    this.status.classList.add('intro__status--error');
  }

  hide(): void {
    if (this.pending) cancelAnimationFrame(this.pending);
    this.el.classList.add('is-leaving');
    setTimeout(() => this.el.remove(), 700);
  }
}
