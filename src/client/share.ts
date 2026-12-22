import type { Role, Sharing } from '../shared/protocol';
import { clear, h, promptDialog, toast } from './dom';

const LINK_LABELS: Record<Sharing['link'], string> = {
  edit: 'リンクを知っている人は編集できる',
  view: 'リンクを知っている人は閲覧のみ',
  none: '招待した人だけ',
};

/** Copy the link; the owner can also decide who may open the project and what they may do. */
export async function openShare(api: string, role: Role): Promise<void> {
  const res = await fetch(`${api}/share`).catch(() => null);
  if (!res?.ok) return toast('共有設定を読み込めませんでした', 'error');
  const data = (await res.json()) as { owner: string | null; sharing: Sharing };
  const sharing = data.sharing;
  const isOwner = role === 'owner';

  const url = h('input', { type: 'text', readOnly: true, value: location.href, 'aria-label': '共有リンク' });
  const copy = h('button', { class: 'btn primary', type: 'button' }, 'コピー');
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      copy.textContent = 'コピーしました';
      setTimeout(() => (copy.textContent = 'コピー'), 1500);
    } catch {
      url.select();
    }
  };

  const save = async () => {
    const r = await fetch(`${api}/share`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(sharing),
    }).catch(() => null);
    if (!r?.ok) toast('共有設定を保存できませんでした', 'error');
  };

  const transfer = async () => {
    const email = await promptDialog({ title: 'オーナーを譲る', label: '新しいオーナーのメールアドレス。あなたは編集者として残り、共有設定の変更や削除はできなくなります。', okLabel: '譲る' });
    if (!email?.trim()) return;
    const r = await fetch(`${api}/owner`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) }).catch(() => null);
    if (!r?.ok) return toast(((await r?.json().catch(() => null)) as { error?: string } | null)?.error ?? '変更できませんでした', 'error');
    dialog.close();
    toast('オーナーを変更しました');
  };
  const body = h('div');
  if (isOwner) {
    const link = h(
      'select',
      { class: 'select', 'aria-label': 'リンクの権限' },
      ...(Object.keys(LINK_LABELS) as Sharing['link'][]).map((v) => h('option', { value: v, selected: sharing.link === v }, LINK_LABELS[v])),
    );
    link.addEventListener('change', () => {
      sharing.link = link.value as Sharing['link'];
      void save();
    });
    const roleSelect = (value: 'edit' | 'view', onChange: (v: 'edit' | 'view') => void) => {
      const el = h('select', { class: 'select', 'aria-label': '権限' }, h('option', { value: 'edit', selected: value === 'edit' }, '編集'), h('option', { value: 'view', selected: value === 'view' }, '閲覧のみ'));
      el.addEventListener('change', () => onChange(el.value as 'edit' | 'view'));
      return el;
    };
    const members = h('ul', { class: 'members' });
    const renderMembers = () => {
      clear(members);
      const entries = Object.entries(sharing.members).sort(([a], [b]) => a.localeCompare(b));
      if (entries.length === 0) members.append(h('li', { class: 'muted' }, 'まだ誰も招待していません。'));
      for (const [email, memberRole] of entries) {
        members.append(
          h(
            'li',
            null,
            h('span', { class: 'email', title: email }, email),
            roleSelect(memberRole, (v) => {
              sharing.members[email] = v;
              void save();
            }),
            h('button', {
              class: 'btn icon small',
              type: 'button',
              'aria-label': `${email} を外す`,
              title: '外す',
              onclick: () => {
                delete sharing.members[email];
                renderMembers();
                void save();
              },
            }, '×'),
          ),
        );
      }
    };
    renderMembers();
    const email = h('input', { type: 'text', placeholder: 'メールアドレス', 'aria-label': '招待するメールアドレス', autocomplete: 'off' });
    let newRole: 'edit' | 'view' = 'edit';
    const add = h('form', { class: 'member-add' }, email, roleSelect('edit', (v) => (newRole = v)), h('button', { class: 'btn', type: 'submit' }, '追加'));
    add.addEventListener('submit', (e) => {
      e.preventDefault();
      const value = email.value.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+$/.test(value)) return toast('メールアドレスの形式が正しくありません', 'error');
      sharing.members[value] = newRole;
      email.value = '';
      renderMembers();
      void save();
    });
    body.append(
      h('h3', null, 'リンクでのアクセス'),
      link,
      h('h3', null, '個別に招待'),
      members,
      add,
      h('h3', null, 'オーナー'),
      h('button', { class: 'btn small', type: 'button', onclick: () => void transfer() }, 'オーナーを別の人に譲る'),
      h('p', { class: 'muted', style: 'margin-top:12px;font-size:12px' }, 'Cloudflare Access にログインするメールアドレスで指定します。招待した人にもこのリンクを送ってください。変更はすぐに反映されます。'),
    );
  } else {
    body.append(
      h('p', { class: 'muted', style: 'margin-top:14px' }, `${LINK_LABELS[sharing.link]}設定です。${data.owner ? `共有設定を変更できるのはオーナー（${data.owner}）だけです。` : ''}`),
    );
  }

  const dialog = h(
    'dialog',
    { class: 'dialog share' },
    h('h2', null, '共有'),
    h('div', { class: 'share-link' }, url, copy),
    body,
    h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, '閉じる')),
  );
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('click', (e) => e.target === dialog && dialog.close());
  document.body.append(dialog);
  dialog.showModal();
}
