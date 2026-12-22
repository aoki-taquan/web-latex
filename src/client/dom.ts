type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;

/** Tiny hyperscript helper: h('button', { class: 'x', onclick }, 'label'). */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2), value as EventListener);
    } else if (key === 'class') {
      el.className = String(value);
    } else if (key === 'dataset') {
      Object.assign(el.dataset, value);
    } else if (key in el && key !== 'list') {
      (el as unknown as Props)[key] = value;
    } else {
      el.setAttribute(key, value === true ? '' : String(value));
    }
  }
  el.append(...children.filter((c): c is Node | string => c !== null && c !== undefined && c !== false));
  return el;
}

export function clear(el: Element): void {
  el.replaceChildren();
}

let toastTimer = 0;
export function toast(message: string, kind: 'info' | 'error' = 'info'): void {
  let el = document.querySelector<HTMLElement>('.toast');
  if (!el) {
    el = h('div', { class: 'toast', role: 'status' });
    document.body.append(el);
  }
  el.textContent = message;
  el.dataset.kind = kind;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el!.classList.remove('show'), kind === 'error' ? 6000 : 2600);
}

interface PromptOptions {
  title: string;
  label?: string;
  value?: string;
  placeholder?: string;
  okLabel?: string;
  /** Select the part of the value before the extension, like a file manager does. */
  selectStem?: boolean;
  password?: boolean;
}

export function promptDialog(opts: PromptOptions): Promise<string | null> {
  return new Promise((resolve) => {
    const input = h('input', {
      type: opts.password ? 'password' : 'text',
      value: opts.value ?? '',
      placeholder: opts.placeholder ?? '',
      autocomplete: 'off',
      spellcheck: false,
    });
    const dialog = h(
      'dialog',
      { class: 'dialog' },
      h(
        'form',
        { method: 'dialog' },
        h('h2', null, opts.title),
        opts.label ? h('p', { class: 'muted' }, opts.label) : null,
        input,
        h(
          'div',
          { class: 'dialog-actions' },
          h('button', { type: 'button', class: 'btn', onclick: () => dialog.close('cancel') }, 'キャンセル'),
          h('button', { type: 'submit', class: 'btn primary', value: 'ok' }, opts.okLabel ?? 'OK'),
        ),
      ),
    );
    dialog.addEventListener('close', () => {
      const result = dialog.returnValue === 'ok' ? input.value : null;
      dialog.remove();
      resolve(result);
    });
    document.body.append(dialog);
    dialog.showModal();
    input.focus();
    const dot = input.value.lastIndexOf('.');
    const slash = input.value.lastIndexOf('/');
    if (opts.selectStem && dot > slash + 1) input.setSelectionRange(slash + 1, dot);
    else input.select();
  });
}

export function confirmDialog(title: string, message: string, okLabel = 'OK', danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    const dialog = h(
      'dialog',
      { class: 'dialog' },
      h(
        'form',
        { method: 'dialog' },
        h('h2', null, title),
        h('p', { class: 'muted' }, message),
        h(
          'div',
          { class: 'dialog-actions' },
          h('button', { type: 'button', class: 'btn', onclick: () => dialog.close('cancel') }, 'キャンセル'),
          h('button', { type: 'submit', class: 'btn ' + (danger ? 'danger' : 'primary'), value: 'ok' }, okLabel),
        ),
      ),
    );
    dialog.addEventListener('close', () => {
      const ok = dialog.returnValue === 'ok';
      dialog.remove();
      resolve(ok);
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}

export interface MenuItem {
  label: string;
  danger?: boolean;
  action: () => void;
}

/** Popup menu anchored to an element; closes on any outside click or Escape. */
export function showMenu(anchor: HTMLElement, items: MenuItem[]): void {
  document.querySelector('.menu')?.remove();
  const menu = h('div', { class: 'menu', role: 'menu' });
  const close = () => {
    menu.remove();
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('keydown', onKey, true);
  };
  const onDown = (e: Event) => {
    if (!menu.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };
  for (const item of items) {
    menu.append(
      h('button', {
        class: 'menu-item' + (item.danger ? ' danger' : ''),
        role: 'menuitem',
        onclick: () => {
          close();
          item.action();
        },
      }, item.label),
    );
  }
  document.body.append(menu);
  const rect = anchor.getBoundingClientRect();
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  menu.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)) + 'px';
  menu.style.top = (rect.bottom + height + 8 > window.innerHeight ? Math.max(8, rect.top - height - 4) : rect.bottom + 4) + 'px';
  setTimeout(() => {
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
  });
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
