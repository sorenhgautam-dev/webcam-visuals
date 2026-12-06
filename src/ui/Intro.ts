import { h } from './dom';

// First screen. Nothing is requested until the user chooses: the camera only
// starts on "Enable camera", and mouse mode needs no permission at all.

export interface IntroHandlers {
  onCamera: () => void;
  onMouse: () => void;
}

export class Intro {
  readonly el: HTMLElement;
  private readonly status: HTMLElement;
  private readonly cameraBtn: HTMLButtonElement;

  constructor(handlers: IntroHandlers) {
    this.status = h('p', { class: 'intro__status', role: 'status', 'aria-live': 'polite' });
    this.cameraBtn = h('button', { class: 'btn btn--primary', type: 'button', onclick: () => handlers.onCamera() }, 'Enable camera');
    this.el = h(
      'section',
      { class: 'intro', 'aria-labelledby': 'intro-title' },
      h('h1', { id: 'intro-title', class: 'intro__title' }, 'CHROME GOD'),
      h('p', { class: 'intro__lede' }, 'A living mass of liquid chrome that answers your hands, your gaze and your face.'),
      h(
        'ul',
        { class: 'intro__how' },
        h('li', {}, h('b', {}, 'Hands'), ' attract it. Pinch to grab and stretch the surface; two hands expand, compress and twist it.'),
        h('li', {}, h('b', {}, 'Eyes'), ' pull at it. Hold your gaze and it forms; blink for a shockwave, blink twice to change its metal.'),
        h('li', {}, h('b', {}, 'Face'), ' sets the light: turn your head to move the reflections, open your jaw to give it energy.'),
      ),
      h('div', { class: 'intro__actions' }, this.cameraBtn, h('button', { class: 'btn', type: 'button', onclick: () => handlers.onMouse() }, 'Use mouse instead')),
      this.status,
      h('p', { class: 'intro__privacy' }, 'Camera frames are processed on this device by a local model. Nothing is uploaded or recorded.'),
    );
  }

  setBusy(busy: boolean, text = ''): void {
    this.cameraBtn.disabled = busy;
    this.status.textContent = text;
    this.status.classList.remove('intro__status--error');
  }

  setError(text: string): void {
    this.cameraBtn.disabled = false;
    this.cameraBtn.textContent = 'Try camera again';
    this.status.textContent = text;
    this.status.classList.add('intro__status--error');
  }

  hide(): void {
    this.el.classList.add('is-leaving');
    setTimeout(() => this.el.remove(), 700);
  }
}
