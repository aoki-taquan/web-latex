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

/** An edit made while changes are being tracked, waiting to be accepted or rejected. */
export interface Change {
  id: string;
  path: string;
  kind: 'insert' | 'delete';
  start: unknown;
  /** Insertions: where the added text ends. */
  end?: unknown;
  /** Deletions: the removed text, so a rejection can put it back. */
  text?: string;
  name: string;
  color: string;
  at: number;
}

export interface ReviewHost {
  /** Whether edits are currently recorded as suggestions (a project-wide setting). */
  tracking: () => boolean;
  setTracking: (on: boolean) => void;
  textOf: (path: string) => Y.Text | undefined;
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
  const changes = host.doc.getMap<Change>('changes');
  let tab: 'chat' | 'comments' | 'changes' = 'chat';
  let showResolved = false;

  const chatTab = h('button', { class: 'tab active', role: 'tab', 'aria-selected': 'true' }, 'チャット');
  const commentsTab = h('button', { class: 'tab', role: 'tab', 'aria-selected': 'false' }, 'コメント');
  const changesTab = h('button', { class: 'tab', role: 'tab', 'aria-selected': 'false' }, '変更');
  const body = h('div', { class: 'review-body' });
  const closeBtn = h('button', { class: 'btn icon small', 'aria-label': 'パネルを閉じる', title: '閉じる' }, '×');
  const panel = h(
    'aside',
    { class: 'review', hidden: true, 'aria-label': 'チャットとコメント' },
    h('div', { class: 'pane-head' }, h('div', { class: 'tabs', role: 'tablist' }, chatTab, commentsTab, changesTab), h('span', { class: 'spacer' }), closeBtn),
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

  const pos = (value: unknown): number | null =>
    Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(value), host.doc)?.index ?? null;
  const rel = (text: Y.Text, index: number) => Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, index));

  function locateChange(c: Change): { from: number; to: number } | null {
    const from = pos(c.start);
    const to = c.kind === 'insert' ? pos(c.end) : from;
    return from === null || to === null ? null : { from, to: Math.max(from, to) };
  }

  /** Accepting keeps the document as it is; rejecting undoes the edit. */
  function settle(c: Change, accept: boolean): void {
    host.doc.transact(() => {
      const text = host.textOf(c.path);
      const range = locateChange(c);
      if (!accept && text && range) {
        if (c.kind === 'insert') text.delete(range.from, range.to - range.from);
        else text.insert(range.from, c.text ?? '');
      }
      changes.delete(c.id);
    });
  }

  function renderChanges(): void {
    const all = [...changes.values()].sort((a, b) => a.path.localeCompare(b.path) || (locateChange(a)?.from ?? 0) - (locateChange(b)?.from ?? 0));
    const toggle = h('input', { type: 'checkbox', checked: host.tracking(), disabled: !host.canEdit });
    toggle.addEventListener('change', () => host.setTracking(toggle.checked));
    const list = h('div', { class: 'thread-list' });
    list.append(
      h('label', { class: 'track-toggle' }, toggle, h('span', null, h('strong', null, '変更を記録する'), h('br'), h('span', { class: 'muted' }, 'オンの間、全員の編集が提案として残り、あとから承認・却下できます。'))),
    );
    if (all.length === 0) list.append(h('p', { class: 'muted pad' }, '確認待ちの変更はありません。'));
    for (const c of all) {
      const text = host.textOf(c.path);
      const range = locateChange(c);
      const content = c.kind === 'insert' ? (text && range ? text.toString().slice(range.from, range.to) : '') : (c.text ?? '');
      list.append(
        h(
          'div',
          { class: 'thread', dataset: { id: c.id } },
          h(
            'button',
            { class: 'thread-quote', title: 'この場所へ移動', onclick: () => host.reveal({ path: c.path, start: c.start } as Thread) },
            h('span', { class: 'muted' }, `${c.path} · ${c.kind === 'insert' ? '追加' : '削除'}`),
            h('span', { class: 'quote ' + c.kind }, content.replace(/\s+/g, ' ').slice(0, 160) || '（空）'),
          ),
          h('div', { class: 'thread-entry' }, h('strong', { style: `color:${c.color}` }, c.name), ' ', h('span', { class: 'muted' }, time.format(c.at))),
          host.canEdit
            ? h('div', { class: 'thread-actions' }, h('button', { class: 'btn small primary', onclick: () => settle(c, true) }, '承認'), h('button', { class: 'btn small', onclick: () => settle(c, false) }, '却下'))
            : null,
        ),
      );
    }
    const foot =
      host.canEdit && all.length > 1
        ? h(
            'div',
            { class: 'thread-foot' },
            h('button', { class: 'link', onclick: () => all.forEach((c) => settle(c, true)) }, 'すべて承認'),
            ' · ',
            h('button', { class: 'link', onclick: () => [...all].reverse().forEach((c) => settle(c, false)) }, 'すべて却下'),
          )
        : null;
    body.replaceChildren(list, ...(foot ? [foot] : []));
  }

  function render(): void {
    chatTab.classList.toggle('active', tab === 'chat');
    commentsTab.classList.toggle('active', tab === 'comments');
    chatTab.setAttribute('aria-selected', String(tab === 'chat'));
    commentsTab.setAttribute('aria-selected', String(tab === 'comments'));
    const open = [...threads.values()].filter((t) => !t.resolved).length;
    commentsTab.replaceChildren('コメント', ...(open ? [h('span', { class: 'count' }, String(open))] : []));
    changesTab.classList.toggle('active', tab === 'changes');
    changesTab.setAttribute('aria-selected', String(tab === 'changes'));
    changesTab.replaceChildren('変更', ...(changes.size ? [h('span', { class: 'count' }, String(changes.size))] : []));
    if (tab === 'chat') renderChat();
    else if (tab === 'comments') renderComments();
    else renderChanges();
  }

  chatTab.onclick = () => ((tab = 'chat'), render());
  commentsTab.onclick = () => ((tab = 'comments'), render());
  changesTab.onclick = () => ((tab = 'changes'), render());
  changes.observe(() => open() && render());
  // The text of a suggestion grows as its author keeps typing: keep the list current.
  let refresh = 0;
  host.doc.on('afterTransaction', (tr: Y.Transaction) => {
    if (!open() || tab !== 'changes' || changes.size === 0 || tr.changed.size === 0) return;
    clearTimeout(refresh);
    refresh = window.setTimeout(() => open() && tab === 'changes' && renderChanges(), 250);
  });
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
    changes,
    toggle(show = panel.hidden, which?: 'chat' | 'comments' | 'changes'): void {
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
    /** Everything to highlight in this file: open comments and tracked changes. */
    marks(path: string): { id: string; from: number; to: number; kind: 'comment' | 'insert' | 'delete'; text?: string }[] {
      const out: { id: string; from: number; to: number; kind: 'comment' | 'insert' | 'delete'; text?: string }[] = [];
      for (const t of threads.values()) {
        if (t.path !== path || t.resolved) continue;
        const range = api.locate(t);
        if (range && range.to > range.from) out.push({ id: t.id, kind: 'comment', ...range });
      }
      for (const c of changes.values()) {
        if (c.path !== path) continue;
        const range = locateChange(c);
        if (range) out.push({ id: c.id, kind: c.kind, text: c.text, ...range });
      }
      return out;
    },
    /** Turn what the local user just did into suggestions. Positions are those after the edit. */
    record(path: string, text: Y.Text, edits: { from: number; to: number; deleted: string; forward: boolean }[]): void {
      host.doc.transact(() => {
        for (const edit of edits) {
          const mine = [...changes.values()].filter((c) => c.path === path && c.name === host.me.name);
          const located = mine.map((c) => ({ c, range: locateChange(c) })).filter((x) => x.range) as { c: Change; range: { from: number; to: number } }[];
          // Edits inside text this person added under tracking are just part of that suggestion.
          const own = located.find((x) => x.c.kind === 'insert' && x.range.from <= edit.from && edit.to <= x.range.to && (x.range.to > x.range.from || edit.to === edit.from));
          if (edit.deleted && !own) {
            // Deleting character by character grows one suggestion rather than making many.
            const neighbour = located.find((x) => x.c.kind === 'delete' && x.range.from === edit.from);
            if (neighbour) {
              const joined = edit.forward ? (neighbour.c.text ?? '') + edit.deleted : edit.deleted + (neighbour.c.text ?? '');
              changes.set(neighbour.c.id, { ...neighbour.c, text: joined.slice(0, 20000), at: Date.now() });
            } else {
              const id = newId();
              changes.set(id, { id, path, kind: 'delete', start: rel(text, edit.from), text: edit.deleted.slice(0, 20000), name: host.me.name, color: host.me.color, at: Date.now() });
            }
          }
          if (edit.to > edit.from && !own) {
            const id = newId();
            changes.set(id, { id, path, kind: 'insert', start: rel(text, edit.from), end: rel(text, edit.to), name: host.me.name, color: host.me.color, at: Date.now() });
          }
        }
        // An insertion whose text has since been removed again is no longer a change.
        for (const c of [...changes.values()]) {
          const range = c.kind === 'insert' && c.path === path ? locateChange(c) : null;
          if (range && range.to <= range.from) changes.delete(c.id);
        }
      });
    },
    /** Where the comments and changes of a file are, before its text is replaced by a copy. */
    anchors(path: string): Map<string, { from: number; to: number }> {
      const out = new Map<string, { from: number; to: number }>();
      for (const t of threads.values()) {
        const range = t.path === path ? api.locate(t) : null;
        if (range) out.set(t.id, range);
      }
      for (const c of changes.values()) {
        const range = c.path === path ? locateChange(c) : null;
        if (range) out.set(c.id, range);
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
      for (const c of [...changes.values()]) {
        if (c.path !== from) continue;
        const range = positions.get(c.id);
        changes.set(c.id, { ...c, path: to, ...(range ? { start: rel(text, range.from), ...(c.kind === 'insert' ? { end: rel(text, range.to) } : {}) } : {}) });
      }
    },
    focusThread(id: string): void {
      api.toggle(true, changes.has(id) ? 'changes' : 'comments');
      const card = panel.querySelector<HTMLElement>(`.thread[data-id="${id}"]`);
      card?.scrollIntoView({ block: 'nearest' });
      card?.classList.add('active');
      setTimeout(() => card?.classList.remove('active'), 1500);
    },
  };
  return api;
}
