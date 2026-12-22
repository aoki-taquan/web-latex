import * as Y from 'yjs';
import { clear, h } from './dom';

export interface ChatMessage {
  id: string;
  name: string;
  color: string;
  text: string;
  at: number;
}

export interface Reply {
  name: string;
  text: string;
  at: number;
}

/** A comment on a stretch of text. Anchors are Yjs relative positions, so they move with edits. */
export interface Thread {
  id: string;
  path: string;
  start: unknown;
  end: unknown;
  quote: string;
  name: string;
  color: string;
  text: string;
  at: number;
  resolved: boolean;
  replies: Reply[];
}

export interface ReviewHost {
  doc: Y.Doc;
  me: { name: string; color: string };
  canEdit: boolean;
  /** Open the file and put the cursor on the commented text. */
  reveal: (thread: Thread) => void;
  onUnread: (count: number) => void;
  lastSeen: () => number;
  markSeen: (at: number) => void;
}

const MAX_CHAT = 500;
const time = new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

/** The side panel with the project chat and the comment threads. */
export function createReview(host: ReviewHost) {
  const chat = host.doc.getArray<ChatMessage>('chat');
  const threads = host.doc.getMap<Thread>('comments');
  let tab: 'chat' | 'comments' = 'chat';
  let showResolved = false;

  const chatTab = h('button', { class: 'tab active', role: 'tab', 'aria-selected': 'true' }, 'チャット');
  const commentsTab = h('button', { class: 'tab', role: 'tab', 'aria-selected': 'false' }, 'コメント');
  const body = h('div', { class: 'review-body' });
  const closeBtn = h('button', { class: 'btn icon small', 'aria-label': 'パネルを閉じる', title: '閉じる' }, '×');
  const panel = h(
    'aside',
    { class: 'review', hidden: true, 'aria-label': 'チャットとコメント' },
    h('div', { class: 'pane-head' }, h('div', { class: 'tabs', role: 'tablist' }, chatTab, commentsTab), h('span', { class: 'spacer' }), closeBtn),
    body,
  );

  const unread = () => chat.toArray().filter((m) => m.at > host.lastSeen() && m.name !== host.me.name).length;
  const open = () => !panel.hidden;

  function renderChat(): void {
    const list = h('div', { class: 'chat-list', role: 'log', 'aria-live': 'polite' });
    const messages = chat.toArray();
    if (messages.length === 0) list.append(h('p', { class: 'muted pad' }, 'まだメッセージはありません。共同編集者への連絡に使えます。'));
    let previous: ChatMessage | null = null;
    for (const m of messages) {
      const mine = m.name === host.me.name;
      // Consecutive messages from one person within a few minutes share a header.
      if (!previous || previous.name !== m.name || m.at - previous.at > 5 * 60_000) {
        list.append(h('div', { class: 'chat-meta' + (mine ? ' mine' : '') }, h('strong', { style: `color:${m.color}` }, m.name), ' ', h('span', { class: 'muted' }, time.format(m.at))));
      }
      list.append(h('div', { class: 'chat-msg' + (mine ? ' mine' : '') }, m.text));
      previous = m;
    }
    const input = h('textarea', { rows: 2, placeholder: host.canEdit ? 'メッセージを入力（Enter で送信、Shift + Enter で改行）' : '閲覧のみの権限では送信できません', 'aria-label': 'メッセージ', disabled: !host.canEdit });
    const send = () => {
      const text = input.value.trim();
      if (!text) return;
      host.doc.transact(() => {
        chat.push([{ id: newId(), name: host.me.name, color: host.me.color, text: text.slice(0, 4000), at: Date.now() }]);
        if (chat.length > MAX_CHAT) chat.delete(0, chat.length - MAX_CHAT);
      });
      input.value = '';
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        send();
      }
    });
    body.replaceChildren(list, h('div', { class: 'chat-input' }, input));
    list.scrollTop = list.scrollHeight;
    if (messages.length > 0) host.markSeen(messages[messages.length - 1].at);
    host.onUnread(0);
  }

  function update(thread: Thread, change: Partial<Thread>): void {
    threads.set(thread.id, { ...thread, ...change });
  }

  function renderComments(): void {
    const all = [...threads.values()].sort((a, b) => a.at - b.at);
    const shown = all.filter((t) => showResolved || !t.resolved);
    const resolvedCount = all.filter((t) => t.resolved).length;
    const list = h('div', { class: 'thread-list' });
    if (shown.length === 0) {
      list.append(h('p', { class: 'muted pad' }, all.length === 0 ? 'まだコメントはありません。エディタで文字を選択して「コメント」を押すと追加できます。' : '未解決のコメントはありません。'));
    }
    for (const t of shown) {
      const reply = h('input', { type: 'text', placeholder: '返信…', 'aria-label': '返信' });
      const form = h('form', { class: 'thread-reply' }, reply);
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const text = reply.value.trim();
        if (text) update(t, { replies: [...t.replies, { name: host.me.name, text: text.slice(0, 4000), at: Date.now() }] });
      });
      const card = h(
        'div',
        { class: 'thread' + (t.resolved ? ' resolved' : ''), dataset: { id: t.id } },
        h('button', { class: 'thread-quote', title: 'この場所へ移動', onclick: () => host.reveal(t) }, h('span', { class: 'muted' }, t.path), h('span', { class: 'quote' }, t.quote)),
        h('div', { class: 'thread-entry' }, h('strong', { style: `color:${t.color}` }, t.name), ' ', h('span', { class: 'muted' }, time.format(t.at)), h('p', null, t.text)),
        ...t.replies.map((r) => h('div', { class: 'thread-entry reply' }, h('strong', null, r.name), ' ', h('span', { class: 'muted' }, time.format(r.at)), h('p', null, r.text))),
        host.canEdit
          ? h(
              'div',
              { class: 'thread-actions' },
              t.resolved ? null : form,
              h('button', { class: 'btn small', onclick: () => update(t, { resolved: !t.resolved }) }, t.resolved ? '再開' : '解決'),
              h('button', { class: 'btn small', 'aria-label': 'コメントを削除', title: '削除', onclick: () => threads.delete(t.id) }, '削除'),
            )
          : null,
      );
      list.append(card);
    }
    const toggle = resolvedCount
      ? h('button', { class: 'link', onclick: () => ((showResolved = !showResolved), renderComments()) }, showResolved ? '解決済みを隠す' : `解決済みも表示 (${resolvedCount})`)
      : null;
    body.replaceChildren(list, ...(toggle ? [h('div', { class: 'thread-foot' }, toggle)] : []));
  }

  function render(): void {
    chatTab.classList.toggle('active', tab === 'chat');
    commentsTab.classList.toggle('active', tab === 'comments');
    chatTab.setAttribute('aria-selected', String(tab === 'chat'));
    commentsTab.setAttribute('aria-selected', String(tab === 'comments'));
    const open = [...threads.values()].filter((t) => !t.resolved).length;
    commentsTab.replaceChildren('コメント', ...(open ? [h('span', { class: 'count' }, String(open))] : []));
    if (tab === 'chat') renderChat();
    else renderComments();
  }

  chatTab.onclick = () => ((tab = 'chat'), render());
  commentsTab.onclick = () => ((tab = 'comments'), render());
  closeBtn.onclick = () => api.toggle(false);
  chat.observe(() => {
    if (open() && tab === 'chat') renderChat();
    else host.onUnread(unread());
  });
  threads.observe(() => {
    // Typing a reply must not be interrupted by someone else's change to another thread.
    if (open() && !(document.activeElement instanceof HTMLInputElement && panel.contains(document.activeElement))) render();
  });

  const api = {
    panel,
    threads,
    toggle(show = panel.hidden, which?: 'chat' | 'comments'): void {
      panel.hidden = !show;
      if (which) tab = which;
      if (show) render();
      else clear(body);
    },
    /** Called once the document is loaded. */
    start(): void {
      host.onUnread(unread());
    },
    add(path: string, text: Y.Text, from: number, to: number, comment: string): void {
      const thread: Thread = {
        id: newId(),
        path,
        start: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, from)),
        end: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, to)),
        quote: text.toString().slice(from, to).replace(/\s+/g, ' ').slice(0, 120),
        name: host.me.name,
        color: host.me.color,
        text: comment.slice(0, 4000),
        at: Date.now(),
        resolved: false,
        replies: [],
      };
      threads.set(thread.id, thread);
      api.toggle(true, 'comments');
    },
    /** Where each open thread on this file currently sits. */
    ranges(path: string): { id: string; from: number; to: number }[] {
      const out: { id: string; from: number; to: number }[] = [];
      for (const t of threads.values()) {
        if (t.path !== path || t.resolved) continue;
        const range = api.locate(t);
        if (range && range.to > range.from) out.push({ id: t.id, ...range });
      }
      return out;
    },
    locate(t: Thread): { from: number; to: number } | null {
      const a = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(t.start), host.doc);
      const b = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(t.end), host.doc);
      return a && b ? { from: a.index, to: b.index } : null;
    },
    /** A file was re-created under a new name: move its threads and anchor them to the new text. */
    reanchor(from: string, to: string, text: Y.Text, positions: Map<string, { from: number; to: number }>): void {
      for (const t of [...threads.values()]) {
        if (t.path !== from) continue;
        const range = positions.get(t.id);
        threads.set(t.id, {
          ...t,
          path: to,
          ...(range
            ? {
                start: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, range.from)),
                end: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, range.to)),
              }
            : {}),
        });
      }
    },
    focusThread(id: string): void {
      api.toggle(true, 'comments');
      const card = panel.querySelector<HTMLElement>(`.thread[data-id="${id}"]`);
      card?.scrollIntoView({ block: 'nearest' });
      card?.classList.add('active');
      setTimeout(() => card?.classList.remove('active'), 1500);
    },
  };
  return api;
}
