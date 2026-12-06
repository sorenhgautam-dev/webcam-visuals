import './style.css';
import { probeCapabilities, type Capability } from './diagnostics/capabilities';

const root = document.getElementById('app');
if (!root) throw new Error('Missing #app element');

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderReport(caps: readonly Capability[]): HTMLElement {
  const list = el('dl', 'caps');
  for (const cap of caps) {
    const row = el('div', `cap cap--${cap.status}`);
    row.append(
      el('dt', 'cap__label', cap.label),
      el('dd', 'cap__status', cap.status),
      el('dd', 'cap__detail', cap.detail),
    );
    list.append(row);
  }
  return list;
}

root.append(
  el('h1', undefined, 'CHROME GOD'),
  el(
    'p',
    'lede',
    'Foundation build. The experience is not implemented yet. Below is what this browser reports; ' +
      'detection is not proof of performance, camera access or correct rendering.',
  ),
);

const status = el('p', 'lede', 'Probing…');
root.append(status);

probeCapabilities()
  .then((caps) => status.replaceWith(renderReport(caps)))
  .catch((e: unknown) => {
    status.textContent = `Probe failed: ${e instanceof Error ? e.message : String(e)}`;
  });
