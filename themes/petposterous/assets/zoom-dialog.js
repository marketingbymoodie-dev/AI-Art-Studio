import { Component } from '@theme/component';
import { DialogCloseEvent } from '@theme/dialog';

/**
 * Product zoom for Pet Stage.
 *
 * Desktop (hover + fine pointer) does not open. Touch opens on a double-tap
 * and shows only the image already on screen, fitted to the viewport.
 * The catalogue list inside the dialog is never shown.
 *
 * @typedef {object} Refs
 * @property {HTMLDialogElement} dialog - The dialog element.
 * @property {HTMLElement[]} media - Unused catalogue slides, kept for the theme refs.
 * @property {HTMLElement} thumbnails - Unused thumbnail strip, kept for the theme refs.
 *
 * @extends Component<Refs>
 */
export class ZoomDialog extends Component {
  requiredRefs = ['dialog', 'media', 'thumbnails'];

  #lastTap = 0;
  #token = 0;

  connectedCallback() {
    super.connectedCallback();
    installFitZoomStyles();
    const gallery = this.closest('media-gallery');
    if (gallery) gallery.style.setProperty('touch-action', 'manipulation');
    this.refs.dialog.addEventListener('click', this.#handleDialogClick);
    this.refs.dialog.addEventListener('cancel', this.#handleCancel);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.refs.dialog.removeEventListener('click', this.#handleDialogClick);
    this.refs.dialog.removeEventListener('cancel', this.#handleCancel);
  }

  /**
   * Desktop never opens. Touch opens on the second tap.
   * @param {number} _index
   * @param {Event} [event]
   */
  open(_index, event) {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    if (!touchZoom()) return;

    const now = Date.now();
    if (now - this.#lastTap > 500) {
      this.#lastTap = now;
      return;
    }
    this.#lastTap = 0;
    this.#showOnScreenImage();
  }

  /** High-resolution catalogue swaps are the blank-shirt fallback. Never run them. */
  loadHighResolutionImage() {
    return false;
  }

  handleScroll = () => {};

  #handleDialogClick = (event) => {
    if (event.target === this.refs.dialog) this.closeDialog();
  };

  #handleCancel = (event) => {
    event.preventDefault();
    this.closeDialog();
  };

  #onScreenImage() {
    const gallery = this.closest('media-gallery');
    const root = gallery || document;
    const imgs = root.querySelectorAll('img');
    let best = null;
    let bestArea = 0;
    for (const img of imgs) {
      if (!(img instanceof HTMLImageElement)) continue;
      if (img.closest('dialog, zoom-dialog')) continue;
      const slide = img.closest('slideshow-slide, li');
      if (slide?.getAttribute('aria-hidden') === 'true') continue;
      const box = img.getBoundingClientRect();
      if (box.width < 80 || box.height < 80) continue;
      const area = box.width * box.height;
      if (area > bestArea) {
        best = img;
        bestArea = area;
      }
    }
    return best;
  }

  #showOnScreenImage() {
    const source = this.#onScreenImage();
    const src = source?.currentSrc || source?.src || '';
    if (!source || !src) return;

    const token = ++this.#token;
    const { dialog } = this.refs;
    let frame = dialog.querySelector('.appai-fit-zoom');
    if (!(frame instanceof HTMLElement)) {
      frame = document.createElement('div');
      frame.className = 'appai-fit-zoom appai-my-pet';
      dialog.appendChild(frame);
    }
    let img = frame.querySelector('img');
    if (!(img instanceof HTMLImageElement)) {
      img = document.createElement('img');
      img.className = 'appai-fit-zoom__img';
      frame.appendChild(img);
    }
    img.alt = source.alt || '';
    img.src = src;
    if (token !== this.#token || !touchZoom()) return;
    if (!dialog.open) dialog.showModal();
  }

  close() {
    this.closeDialog();
  }

  closeDialog() {
    this.#token++;
    this.#lastTap = 0;
    const { dialog } = this.refs;
    if (!dialog) return;
    dialog.classList.remove('dialog--closed');
    if (!dialog.open) return;
    dialog.close();
    window.dispatchEvent(new DialogCloseEvent());
  }

  /**
   * @param {KeyboardEvent} event
   */
  handleKeyDown(event) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    this.closeDialog();
  }

  handleThumbnailClick() {}

  handleThumbnailPointerEnter() {}

  selectThumbnail() {}
}

if (!customElements.get('zoom-dialog')) {
  customElements.define('zoom-dialog', ZoomDialog);
}

function touchZoom() {
  return window.matchMedia('(pointer: coarse)').matches || window.matchMedia('(hover: none)').matches;
}

function installFitZoomStyles() {
  if (document.getElementById('appai-fit-zoom-style')) return;
  const style = document.createElement('style');
  style.id = 'appai-fit-zoom-style';
  style.textContent = `
    @media (hover: hover) and (pointer: fine) {
      .product-media-container__zoom-button {
        display: none !important;
        cursor: default !important;
      }
      .product-media-container--zoomable.product-media-container--image {
        cursor: default !important;
      }
    }
    media-gallery {
      touch-action: manipulation;
    }
    zoom-dialog .dialog-thumbnails-list-container,
    zoom-dialog .dialog-zoomed-gallery {
      display: none !important;
    }
    zoom-dialog dialog.dialog-zoomed-gallery__dialog[open] {
      display: flex !important;
      align-items: center !important;
      justify-content: center !important;
      width: 100vw !important;
      height: 100vh !important;
      max-width: 100vw !important;
      max-height: 100vh !important;
      margin: 0 !important;
      padding: 0 !important;
      overflow: hidden !important;
      box-sizing: border-box !important;
    }
    zoom-dialog .dialog-zoomed-gallery__close-button {
      position: fixed;
      top: 12px;
      right: 12px;
      z-index: 6;
    }
    zoom-dialog .appai-fit-zoom {
      width: 100vw;
      height: 100vh;
      max-width: 100vw;
      max-height: 100vh;
      margin: 0 !important;
      display: flex;
      align-items: center;
      justify-content: center;
      pointer-events: none;
      background: transparent;
    }
    zoom-dialog img.appai-fit-zoom__img {
      width: auto !important;
      height: auto !important;
      max-width: 100vw !important;
      max-height: 100vh !important;
      object-fit: contain !important;
      object-position: center center !important;
      pointer-events: auto;
    }
  `;
  document.head.appendChild(style);
}
