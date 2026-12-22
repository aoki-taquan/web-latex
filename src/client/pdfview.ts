import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { clear, h } from './dom';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const ZOOM_STEPS = [0.5, 0.67, 0.8, 1, 1.25, 1.5, 2, 3];

/** Continuous-scroll PDF viewer. Pages are rendered lazily as they come into view. */
export class PdfView {
  readonly pages = h('div', { class: 'pdf-pages' });
  private doc: pdfjs.PDFDocumentProxy | null = null;
  private zoom = 1; // 1 = fit width
  private observer: IntersectionObserver;
  private rendered = new WeakSet<Element>();
  private generation = 0;
  private resizeTimer = 0;
  private lastWidth = 0;
  onZoomChange: (label: string) => void = () => {};

  constructor(private container: HTMLElement) {
    container.append(this.pages);
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) if (entry.isIntersecting) void this.renderPage(entry.target as HTMLElement);
      },
      { root: container, rootMargin: '600px 0px' },
    );
    new ResizeObserver(() => {
      if (Math.abs(container.clientWidth - this.lastWidth) < 8) return;
      clearTimeout(this.resizeTimer);
      this.resizeTimer = window.setTimeout(() => void this.layout(), 150);
    }).observe(container);
  }

  get hasDocument(): boolean {
    return this.doc !== null;
  }

  async load(data: ArrayBuffer): Promise<void> {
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

  /** (Re)create page placeholders at the current size, keeping the reading position. */
  private async layout(): Promise<void> {
    const doc = this.doc;
    if (!doc) return;
    const generation = ++this.generation;
    this.lastWidth = this.container.clientWidth;
    const available = Math.max(200, this.container.clientWidth - 32);
    const scrollRatio = this.container.scrollHeight > 0 ? this.container.scrollTop / this.container.scrollHeight : 0;

    const first = await doc.getPage(1);
    if (generation !== this.generation) return;
    const base = first.getViewport({ scale: 1 });
    const scale = (available / base.width) * this.zoom;

    this.observer.disconnect();
    const holders: HTMLElement[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const holder = h('div', { class: 'pdf-page', dataset: { page: String(n), scale: String(scale) } });
      // Assume uniform page size until the page itself is measured during rendering.
      holder.style.width = Math.floor(base.width * scale) + 'px';
      holder.style.height = Math.floor(base.height * scale) + 'px';
      holders.push(holder);
    }
    clear(this.pages);
    this.pages.append(...holders);
    this.container.scrollTop = scrollRatio * this.container.scrollHeight;
    for (const holder of holders) this.observer.observe(holder);
    this.onZoomChange(this.zoom === 1 ? '幅に合わせる' : Math.round(this.zoom * 100) + '%');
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
      if (generation === this.generation && holder.isConnected) holder.replaceChildren(canvas);
    } catch (err) {
      if (generation === this.generation) console.warn('failed to render page', holder.dataset.page, err);
    }
  }
}
