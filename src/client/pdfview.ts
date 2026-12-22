import type * as PdfJs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { clear, h } from './dom';

// pdf.js is large and only needed once there is a PDF: load it apart from the editor.
let pdfjs!: typeof PdfJs;
let loading: Promise<void> | null = null;
function loadPdfJs(): Promise<void> {
  loading ??= import('pdfjs-dist').then((mod) => {
    pdfjs = mod;
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  });
  return loading;
}

const ZOOM_STEPS = [0.5, 0.67, 0.8, 1, 1.25, 1.5, 2, 3];

/** A position on a page in PDF points, measured from the top-left corner. */
export interface PdfPoint {
  page: number;
  x: number;
  y: number;
}

/** Continuous-scroll PDF viewer. Pages are rendered lazily as they come into view. */
export class PdfView {
  readonly pages = h('div', { class: 'pdf-pages' });
  private doc: PdfJs.PDFDocumentProxy | null = null;
  private zoom = 1; // 1 = fit width
  private observer: IntersectionObserver;
  /** Frees pages that are far from view, so a long document does not keep hundreds of bitmaps alive. */
  private evictor: IntersectionObserver;
  private rendered = new WeakSet<Element>();
  private generation = 0;
  private resizeTimer = 0;
  private lastWidth = 0;
  private currentPage = 1;
  onZoomChange: (label: string) => void = () => {};
  onPageChange: (page: number, total: number) => void = () => {};
  /** Double-click on the page: jump to the source that produced this spot. */
  onLocate: (point: PdfPoint) => void = () => {};

  constructor(private container: HTMLElement) {
    container.append(this.pages);
    // Ctrl/Cmd + wheel (and trackpad pinch, which browsers report the same way) zooms the PDF, not the page.
    let wheel = 0;
    container.addEventListener(
      'wheel',
      (e) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        wheel += e.deltaY;
        if (Math.abs(wheel) < 40) return;
        this.setZoom(wheel < 0 ? 1 : -1);
        wheel = 0;
      },
      { passive: false },
    );
    container.addEventListener('keydown', (e) => {
      if (e.target !== container) return;
      if (e.key === '+' || e.key === '=') this.setZoom(1);
      else if (e.key === '-') this.setZoom(-1);
      else if (e.key === '0') this.setZoom(0);
    });
    this.evictor = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const holder = entry.target as HTMLElement;
          if (entry.isIntersecting || !this.rendered.has(holder)) continue;
          this.rendered.delete(holder);
          // Zero-sized canvases release their backing store immediately instead of waiting for GC.
          for (const canvas of holder.querySelectorAll('canvas')) canvas.width = canvas.height = 0;
          holder.replaceChildren();
        }
      },
      { root: container, rootMargin: '4000px 0px' },
    );
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) if (entry.isIntersecting) void this.renderPage(entry.target as HTMLElement);
      },
      { root: container, rootMargin: '600px 0px' },
    );
    new ResizeObserver(() => {
      if (container.clientWidth === 0 || Math.abs(container.clientWidth - this.lastWidth) < 8) return;
      clearTimeout(this.resizeTimer);
      this.resizeTimer = window.setTimeout(() => void this.layout(), 150);
    }).observe(container);
    container.addEventListener('scroll', () => this.updateCurrentPage(), { passive: true });
    this.pages.addEventListener('dblclick', (event) => {
      const holder = (event.target as Element).closest<HTMLElement>('.pdf-page');
      if (!holder) return;
      const rect = holder.getBoundingClientRect();
      const scale = Number(holder.dataset.scale);
      this.onLocate({
        page: Number(holder.dataset.page),
        x: (event.clientX - rect.left) / scale,
        y: (event.clientY - rect.top) / scale,
      });
    });
  }

  get hasDocument(): boolean {
    return this.doc !== null;
  }

  async load(data: ArrayBuffer): Promise<void> {
    await loadPdfJs();
    const next = await pdfjs.getDocument({
      data,
      cMapUrl: '/pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/pdfjs/standard_fonts/',
    }).promise;
    const old = this.doc;
    this.doc = next;
    await this.layout();
    void old?.loadingTask.destroy();
  }

  setZoom(direction: 1 | -1 | 0): void {
    if (direction === 0) this.zoom = 1;
    else {
      const idx = ZOOM_STEPS.findIndex((z) => z >= this.zoom - 0.001);
      this.zoom = ZOOM_STEPS[Math.max(0, Math.min(ZOOM_STEPS.length - 1, idx + direction))];
    }
    void this.layout();
  }

  /** Scroll to a spot (PDF points from the top-left of the page) and point at it briefly. */
  reveal(target: PdfPoint & { width?: number; height?: number }): void {
    const holder = this.pages.querySelector<HTMLElement>(`.pdf-page[data-page="${target.page}"]`);
    if (!holder) return;
    const scale = Number(holder.dataset.scale);
    const top = holder.offsetTop + target.y * scale;
    this.container.scrollTo({ top: Math.max(0, top - this.container.clientHeight / 2), behavior: 'smooth' });
    this.pages.querySelectorAll('.pdf-marker').forEach((n) => n.remove());
    const height = Math.max(14, (target.height ?? 0) * scale + 6);
    const marker = h('div', { class: 'pdf-marker' });
    // SyncTeX reports the baseline of the box; the marker spans the line above it.
    marker.style.top = `${target.y * scale - height + 3}px`;
    marker.style.height = `${height}px`;
    holder.append(marker);
    setTimeout(() => marker.remove(), 1800);
  }

  private updateCurrentPage(): void {
    const middle = this.container.scrollTop + this.container.clientHeight / 2;
    let page = 1;
    for (const holder of this.pages.children as HTMLCollectionOf<HTMLElement>) {
      if (holder.offsetTop > middle) break;
      page = Number(holder.dataset.page);
    }
    if (page !== this.currentPage || !this.doc) {
      this.currentPage = page;
    }
    this.onPageChange(this.currentPage, this.doc?.numPages ?? 0);
  }

  /** (Re)create page placeholders at the current size, keeping the reading position. */
  private async layout(): Promise<void> {
    const doc = this.doc;
    if (!doc || this.container.clientWidth === 0) return;
    const generation = ++this.generation;
    this.lastWidth = this.container.clientWidth;
    const available = Math.max(200, this.container.clientWidth - 32);
    const scrollRatio = this.container.scrollHeight > 0 ? this.container.scrollTop / this.container.scrollHeight : 0;

    const first = await doc.getPage(1);
    if (generation !== this.generation) return;
    const base = first.getViewport({ scale: 1 });
    const scale = (available / base.width) * this.zoom;

    this.observer.disconnect();
    this.evictor.disconnect();
    const holders: HTMLElement[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const holder = h('div', { class: 'pdf-page', dataset: { page: String(n), scale: String(scale) } });
      // Assume uniform page size until the page itself is measured during rendering.
      holder.style.width = Math.floor(base.width * scale) + 'px';
      holder.style.height = Math.floor(base.height * scale) + 'px';
      holder.style.setProperty('--total-scale-factor', String(scale));
      holders.push(holder);
    }
    // Keep the old pixels on screen until the new page is drawn, so a recompile does not flash white.
    const previous = new Map<string, HTMLCanvasElement>();
    for (const old of this.pages.querySelectorAll<HTMLElement>('.pdf-page')) {
      const canvas = old.querySelector('canvas');
      if (canvas) previous.set(old.dataset.page!, canvas);
    }
    for (const holder of holders) {
      const canvas = previous.get(holder.dataset.page!);
      if (canvas) holder.append(canvas);
    }
    clear(this.pages);
    this.pages.append(...holders);
    this.container.scrollTop = scrollRatio * this.container.scrollHeight;
    for (const holder of holders) {
      this.observer.observe(holder);
      this.evictor.observe(holder);
    }
    this.onZoomChange(this.zoom === 1 ? '幅に合わせる' : Math.round(this.zoom * 100) + '%');
    this.updateCurrentPage();
  }

  private async renderPage(holder: HTMLElement): Promise<void> {
    const doc = this.doc;
    if (!doc || this.rendered.has(holder)) return;
    this.rendered.add(holder);
    const generation = this.generation;
    try {
      const page = await doc.getPage(Number(holder.dataset.page));
      const scale = Number(holder.dataset.scale);
      const viewport = page.getViewport({ scale });
      const ratio = Math.min(window.devicePixelRatio || 1, 3);
      const canvas = h('canvas', {
        width: Math.floor(viewport.width * ratio),
        height: Math.floor(viewport.height * ratio),
      });
      holder.style.width = Math.floor(viewport.width) + 'px';
      holder.style.height = Math.floor(viewport.height) + 'px';
      await page.render({
        canvas,
        canvasContext: canvas.getContext('2d')!,
        viewport,
        transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined,
      }).promise;
      if (generation !== this.generation || !holder.isConnected || !this.rendered.has(holder)) {
        canvas.width = canvas.height = 0;
        return;
      }
      // Invisible text over the pixels makes the page selectable and searchable.
      const textLayer = h('div', { class: 'textLayer' });
      // Keep anything else on the page (the SyncTeX marker may have been placed before the page was drawn).
      holder.querySelectorAll('canvas, .textLayer').forEach((n) => n.remove());
      holder.prepend(canvas, textLayer);
      await new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: textLayer, viewport }).render();
    } catch (err) {
      if (generation === this.generation) console.warn('failed to render page', holder.dataset.page, err);
    }
  }
}
