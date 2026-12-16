import { Component } from '@theme/component';
import { ThemeEvents, QuantitySelectorUpdateEvent } from '@theme/events';
import { morph } from '@theme/morph';
import { onAnimationEnd } from '@theme/utilities';
import { StandardEvents, ProductSelectEvent, CartLinesUpdateEvent, CartErrorEvent } from '@shopify/events';

/**
 * @typedef {Object} ProductVariant
 * @property {string|number} [id] - Variant ID
 * @property {string} [title] - Variant title
 * @property {string} [name] - Variant name
 * @property {boolean} [available] - Whether variant is available
 * @property {Object} [featured_media] - Featured media object
 * @property {Object} [featured_media.preview_image] - Preview image data
 * @property {string} [featured_media.preview_image.src] - Image source URL
 * @property {string} [featured_media.alt] - Alt text for the image
 */

/**
 * @typedef {HTMLElement & {
 *   source: Element,
 *   destination: Element,
 *   useSourceSize: string | boolean
 * }} FlyToCart
 */

/**
 * @typedef {Object} StickyAddToCartRefs
 * @property {HTMLElement} stickyBar - The floating bar container
 * @property {HTMLButtonElement} addToCartButton - Sticky bar's button
 * @property {HTMLElement} quantityDisplay - Quantity display container
 * @property {HTMLElement} quantityNumber - Quantity number element
 * @property {HTMLImageElement} productImage - Product image element
 */

/**
 * A custom element that manages a sticky add-to-cart bar.
 * Shows when the main buy buttons scroll out of view.
 *
 * @extends {Component<StickyAddToCartRefs>}
 */
class StickyAddToCartComponent extends Component {
  requiredRefs = ['stickyBar', 'addToCartButton', 'quantityDisplay', 'quantityNumber'];

  /** @type {IntersectionObserver | null} */
  #buyButtonsIntersectionObserver = null;

  /** @type {IntersectionObserver | null} */
  #mainBottomObserver = null;

  /** @type {number | undefined} */
  #resetTimeout;

  /** @type {boolean} */
  #isStuck = false;

  /** @type {number | null} */
  #animationTimeout = null;

  /** @type {AbortController} */
  #abortController = new AbortController();

  /** @type {HTMLButtonElement | null} */
  #targetAddToCartButton = null;

  /** @type {HTMLElement | null} */
  #buyButtonsBlock = null;

  /** @type {HTMLElement | null} */
  #section = null;

  /** @type {Node | null} */
  #homeNext = null;

  /** @type {number} */
  #currentQuantity = 1;

  /** @type {boolean} */
  #hiddenByBottom = false;

  /** @type {MutationObserver | null} */
  #variantTitleObserver = null;

  connectedCallback() {
    super.connectedCallback();

    // Docking the bar onto document.body disconnects this element. That
    // aborts the previous listeners and closest('.shopify-section') is null
    // once the host is on body. Keep the section, and listen again, or a
    // scroll back to the main button can never hide the bar.
    if (this.#abortController.signal.aborted) this.#abortController = new AbortController();
    const section = this.closest('.shopify-section');
    if (section instanceof HTMLElement) this.#section = section;
    this.#setupIntersectionObserver();
    this.#watchVariantTitle();
    this.#scheduleSizeLabel();

    // The size gate clears a server-checked size after the bar's first
    // paint, and that clear does not change the label. Retry past it.
    const { signal } = this.#abortController;
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', this.#scheduleSizeLabel, { once: true, signal });
    }

    document.addEventListener(StandardEvents.productSelect, this.#handleProductSelect, { signal });

    document.addEventListener(StandardEvents.cartLinesUpdate, this.#handleCartAddComplete, { signal });
    document.addEventListener(StandardEvents.cartError, this.#handleCartAddComplete, { signal });
    document.addEventListener(ThemeEvents.quantitySelectorUpdate, this.#handleQuantityUpdate, { signal });

    this.#getInitialQuantity();

    // Inbox upgrades <shopify-chat> after the first paint. Re-check then,
    // because an open chat panel should yield the bottom of the screen, and
    // a launcher that is only a button should not.
    customElements.whenDefined('shopify-chat').then(() => {
      if (signal.aborted) return;
      this.#syncFromScroll();
    });
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.#setPagePad(0);
    this.#buyButtonsIntersectionObserver?.disconnect();
    this.#mainBottomObserver?.disconnect();
    this.#variantTitleObserver?.disconnect();
    this.#abortController.abort();
    if (this.#animationTimeout) {
      clearTimeout(this.#animationTimeout);
    }
  }

  /**
   * Sets up the IntersectionObserver to watch the buy buttons visibility
   */
  #setupIntersectionObserver() {
    const productForm = this.#getProductForm();
    if (!productForm) return;

    const buyButtonsBlock = productForm.closest('.buy-buttons-block');
    if (!(buyButtonsBlock instanceof HTMLElement)) return;
    this.#buyButtonsBlock = buyButtonsBlock;
    this.#targetAddToCartButton = productForm.querySelector('[ref="addToCartButton"]');

    const { signal } = this.#abortController;
    const sync = () => this.#syncFromScroll();
    // Mobile scrolls the document. Desktop (>=990px) scrolls .page-wrapper.
    // IntersectionObserver against the viewport misses the second one on some
    // phones, so follow both scrollers directly.
    window.addEventListener('scroll', sync, { passive: true, signal });
    document.addEventListener('scroll', sync, { passive: true, capture: true, signal });
    document.querySelector('.page-wrapper')?.addEventListener('scroll', sync, { passive: true, signal });
    window.visualViewport?.addEventListener('scroll', sync, { signal });
    window.visualViewport?.addEventListener('resize', sync, { signal });
    requestAnimationFrame(sync);
    window.addEventListener('load', sync, { once: true, signal });
  }

  // Public action handlers
  /**
   * Handles the add to cart button click in the sticky bar
   */
  handleAddToCartClick = () => {
    if (!this.#targetAddToCartButton) return;
    this.#targetAddToCartButton.dataset.puppet = 'true';
    this.#targetAddToCartButton.click();
  };

  /**
   * Plays the sticky swoop. The product form calls this only after the add
   * has succeeded, so a refused size click never flies.
   */
  playFlyToCart = async () => {
    const cartIcon = document.querySelector('.header-actions__cart-icon');
    if (!cartIcon || !this.refs.addToCartButton || !this.refs.productImage) return;
    if (this.#resetTimeout) clearTimeout(this.#resetTimeout);

    if (this.refs.addToCartButton.dataset.added !== 'true') {
      this.refs.addToCartButton.dataset.added = 'true';
    }

    const flyToCartElement = /** @type {FlyToCart} */ (document.createElement('fly-to-cart'));
    flyToCartElement.classList.add('fly-to-cart--sticky');
    flyToCartElement.style.setProperty('background-image', `url(${this.refs.productImage.src})`);
    flyToCartElement.useSourceSize = 'true';
    flyToCartElement.source = this.refs.productImage;
    flyToCartElement.destination = cartIcon;

    document.body.appendChild(flyToCartElement);

    await onAnimationEnd([this.refs.addToCartButton, flyToCartElement]);
    this.#resetTimeout = setTimeout(() => {
      this.refs.addToCartButton.removeAttribute('data-added');
    }, 800);
  };

  /**
   * Handles product select events (variant selected and updated)
   * @param {ProductSelectEvent} event - The product select event
   */
  #handleProductSelect = (event) => {
    if (!(event.target instanceof Element) || event.target.closest('product-card')) return;

    // Update variant ID from the event detail (variant:selected part)
    const { optionValueId } = event.detail ?? {};
    if (optionValueId) {
      this.dataset.currentVariantId = optionValueId;
    }

    // Wait for the promise to resolve with variant update data
    if (!event.promise || typeof event.promise.then !== 'function') return;
    event.promise
      .then(({ detail }) => {
        if (!detail?.html) return;

        const { html, productId, resource: variant } = detail;

        if (productId && productId !== this.dataset.productId) return;

        // Get the new sticky add to cart HTML from the server response
        const newStickyAddToCart = /** @type {HTMLElement | null} */ (html.querySelector('sticky-add-to-cart'));
        if (!newStickyAddToCart) return;

        const newStickyBar = newStickyAddToCart.querySelector('[ref="stickyBar"]');
        if (!newStickyBar) return;

        // Store current visibility state before morphing
        const currentStuck = this.refs.stickyBar.getAttribute('data-stuck') || 'false';
        const variantAvailable = newStickyAddToCart.dataset.variantAvailable;

        // Morph the entire sticky bar content
        morph(this.refs.stickyBar, newStickyBar, { childrenOnly: true });

        // Restore visibility state after morphing
        this.refs.stickyBar.setAttribute('data-stuck', currentStuck);
        this.dataset.variantAvailable = variantAvailable;

        // Update the dataset attributes with new variant info
        if (variant && variant.id) {
          this.dataset.currentVariantId = variant.id;
        }

        // Re-cache the target add to cart button after morphing
        const productForm = this.#getProductForm();
        if (productForm) {
          this.#targetAddToCartButton = productForm.querySelector('[ref="addToCartButton"]');
        }

        if (variant == null) {
          this.#handleVariantUnavailable();
        }
        this.#scheduleSizeLabel();
        this.#watchVariantTitle();
        // Restore the current quantity display if needed
        this.#updateButtonText();
      })
      .catch((error) => {
        if (error?.name !== 'AbortError') console.warn('[sticky-add-to-cart] Event promise rejected:', error);
      });
  };

  /**
   * Updates the variant title based on selected options when the variant is unavailable
   */
  #handleVariantUnavailable = () => {
    this.dataset.currentVariantId = '';
    const variantTitleElement = this.querySelector('.sticky-add-to-cart__variant');
    const productId = this.dataset.productId;
    const variantPicker = document.querySelector(`variant-picker[data-product-id="${productId}"]`);
    if (!variantTitleElement || !variantPicker) return;

    const selectedOptions = Array.from(variantPicker.querySelectorAll('input:checked'))
      .map((option) => /** @type {HTMLInputElement} */ (option).value)
      .filter((value) => value !== '')
      .join(' / ');
    if (!selectedOptions) return;
    variantTitleElement.textContent = selectedOptions;
    this.#syncUnselectedSizeLabel();
  };

  /**
   * The size gate leaves the size radios unchecked, but the sticky bar is
   * rendered from the resolved variant, whose title still ends in the first
   * size (usually S). Until a size is actually chosen, show the other
   * selected options only. My Pet uses this same bar and the same gate.
   */
  #scheduleSizeLabel = () => {
    this.#syncUnselectedSizeLabel();
    const { signal } = this.#abortController;
    for (const delay of [0, 50, 400]) {
      const timer = setTimeout(() => this.#syncUnselectedSizeLabel(), delay);
      signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    }
  };

  #syncUnselectedSizeLabel = () => {
    const label = this.#unselectedSizeLabel();
    if (label == null) return;
    const variantTitleElement = this.querySelector('.sticky-add-to-cart__variant');
    if (!variantTitleElement || variantTitleElement.textContent?.trim() === label) return;
    variantTitleElement.textContent = label;
  };

  /**
   * A section morph replaces the variant node. Watch the bar so a later
   * rewrite, including a My Pet variant refresh, cannot put the size back
   * while it is still unchosen.
   */
  #watchVariantTitle() {
    this.#variantTitleObserver?.disconnect();
    const bar = this.refs.stickyBar;
    if (!bar) return;
    this.#variantTitleObserver = new MutationObserver(() => this.#syncUnselectedSizeLabel());
    this.#variantTitleObserver.observe(bar, { childList: true, characterData: true, subtree: true });
  }

  /**
   * Null when the size is chosen or this product has no size gate, so the
   * server title (colour and size) stays. Otherwise the colour, or a prompt.
   * @returns {string | null}
   */
  #unselectedSizeLabel() {
    const form = this.#sizeGateForm();
    if (!form) return null;
    const section = this.#section || this.closest('.shopify-section') || document;
    const field = section.querySelector('[data-bmp-size-fieldset]');
    if (!(field instanceof HTMLElement)) return null;
    const radios = field.querySelectorAll('input[type="radio"]');
    if (radios.length < 2 || field.querySelector('input[type="radio"]:checked')) return null;

    const sizeName = (form.getAttribute('data-bmp-size-option') || 'Size').trim().toLowerCase();
    const picker = section.querySelector('variant-picker');
    /** @type {string[]} */
    const chosen = [];
    picker?.querySelectorAll('input[type="radio"]:checked').forEach((input) => {
      if (!(input instanceof HTMLInputElement) || input.closest('[data-bmp-size-fieldset]')) return;
      const optionName = (input.getAttribute('data-option-name') || '').trim().toLowerCase();
      if (optionName && optionName === sizeName) return;
      const value = input.value.trim();
      if (value) chosen.push(value);
    });
    return chosen.length ? chosen.join(' / ') : 'Select a size';
  }

  /** @returns {Element | null} */
  #sizeGateForm() {
    const section = this.#section || this.closest('.shopify-section') || document;
    const productId = this.dataset.productId;
    const forms = section.querySelectorAll('product-form-component[data-bmp-size-required]');
    for (const form of forms) {
      if (!productId || form instanceof HTMLElement && form.dataset.productId === productId) return form;
    }
    return forms[0] ?? null;
  }

  /**
   * Handles cart add complete (success or error) - resets puppet flag
   * @param {CartLinesUpdateEvent | CartErrorEvent} event - The cart event
   */
  #handleCartAddComplete = (event) => {
    // Reset the puppet flag only after the cart operation's promise settles,
    // not when the event is first dispatched (before the HTTP request completes).
    const resetPuppet = () => {
      if (this.#targetAddToCartButton) {
        this.#targetAddToCartButton.dataset.puppet = 'false';
      }
    };

    // CartLinesUpdateEvent has a promise; CartErrorEvent does not (error already happened).
    if ('promise' in event && event.promise instanceof Promise) {
      event.promise.finally(resetPuppet);
    } else {
      resetPuppet();
    }
  };

  /**
   * Handles quantity selector update events
   * @param {QuantitySelectorUpdateEvent} event - The quantity update event
   */
  #handleQuantityUpdate = (event) => {
    // Only respond to product page quantity selector updates, not cart drawer
    if (event.detail.cartLine) return;

    this.#currentQuantity = event.detail.quantity;
    this.#updateButtonText();
  };

  /**
   * Shows the sticky bar with animation
   */
  #showStickyBar() {
    const { stickyBar } = this.refs;
    this.#isStuck = true;
    this.#dockToBody();
    stickyBar.dataset.stuck = 'true';
    this.#placeBar();
  }

  /**
   * Hides the sticky bar with animation
   */
  #hideStickyBar() {
    const { stickyBar } = this.refs;
    this.#isStuck = false;
    stickyBar.dataset.stuck = 'false';
    this.#placeBar();
    this.#restoreHome();
  }

  /**
   * The bar is position:fixed, but a transformed ancestor (a mobile
   * page-wrapper, a chat drawer) makes that fixed box scroll away with the
   * product section. While it is showing, hang the host on document.body so
   * it uses the viewport.
   */
  #dockToBody() {
    if (this.parentElement === document.body) return;
    this.#homeNext = this.nextSibling;
    this.#section = this.#section || this.closest('.shopify-section');
    document.body.appendChild(this);
  }

  #restoreHome() {
    const home = this.#section;
    if (!home || this.parentElement !== document.body) return;
    home.insertBefore(this, this.#homeNext);
  }

  /**
   * Sit on the visual viewport, above the browser chrome, and pad the
   * scrolling page by the bar height so the footer is not covered.
   */
  #placeBar() {
    const bar = this.refs.stickyBar;
    if (!bar) return;
    if (!this.#isStuck) {
      bar.style.bottom = '';
      this.#setPagePad(0);
      return;
    }
    const vv = window.visualViewport;
    const obscured = vv ? Math.max(0, window.innerHeight - vv.offsetTop - vv.height) : 0;
    const lift = obscured + this.#chatButtonLift();
    bar.style.bottom = lift ? `${Math.round(lift)}px` : '';
    const height = Math.ceil(bar.getBoundingClientRect().height);
    this.#setPagePad(height);
  }

  /**
   * @param {number} height
   */
  #setPagePad(height) {
    const px = height > 0 ? `${height}px` : '';
    const scroller = this.#pageScroller();
    if (scroller instanceof HTMLElement && scroller !== document.body && scroller !== document.documentElement) {
      scroller.style.paddingBottom = px;
      document.body.style.paddingBottom = '';
      return;
    }
    document.body.style.paddingBottom = px;
  }

  /** @returns {Element | null} */
  #pageScroller() {
    const wrapper = document.querySelector('.page-wrapper');
    if (wrapper instanceof HTMLElement) {
      const overflow = getComputedStyle(wrapper).overflowY;
      if (overflow === 'auto' || overflow === 'scroll') return wrapper;
    }
    return document.scrollingElement;
  }

  /**
   * Show only after the main add-to-cart button has left the top of the
   * screen. Hide again when it comes back, when the footer reaches the bar,
   * or when the chat panel is actually open.
   */
  #syncFromScroll() {
    const target = this.#targetAddToCartButton || this.#buyButtonsBlock;
    if (!(target instanceof HTMLElement)) return;
    const rect = target.getBoundingClientRect();
    if (rect.height < 20) return;
    const scrolledPast = rect.bottom <= 1;
    const footer = document.querySelector('footer') ?? document.querySelector('[class*="footer-group"]');
    const footerTop = footer instanceof HTMLElement ? footer.getBoundingClientRect().top : Number.POSITIVE_INFINITY;
    const viewBottom = window.visualViewport
      ? window.visualViewport.offsetTop + window.visualViewport.height
      : window.innerHeight;
    const footerCoversBar = footerTop < viewBottom - 8;
    this.#hiddenByBottom = footerCoversBar;
    if (scrolledPast && !footerCoversBar && !this.#chatPanelOpen()) this.#showStickyBar();
    else this.#hideStickyBar();
  }

  /**
   * An upgraded <shopify-chat> used to hide the bar entirely. The element is
   * on every page; only an open panel should take the bottom of the screen.
   * A small launcher just lifts the bar.
   * @returns {boolean}
   */
  #chatPanelOpen() {
    if (!customElements.get('shopify-chat')) return false;
    const chat = document.querySelector('shopify-chat');
    if (!(chat instanceof HTMLElement) || !chat.hasAttribute('open')) return false;
    const box = chat.getBoundingClientRect();
    return box.width > 180 && box.height > 180;
  }

  /** @returns {number} */
  #chatButtonLift() {
    if (!customElements.get('shopify-chat')) return 0;
    const chat = document.querySelector('shopify-chat');
    if (!(chat instanceof HTMLElement) || chat.hasAttribute('open')) return 0;
    const box = chat.getBoundingClientRect();
    if (box.width < 20 || box.height < 20 || box.width > 120 || box.height > 120) return 0;
    const viewBottom = window.visualViewport
      ? window.visualViewport.offsetTop + window.visualViewport.height
      : window.innerHeight;
    if (box.bottom < viewBottom - 80) return 0;
    return box.height + 8;
  }

  /**
   * Gets the product form element
   * @returns {HTMLElement | null}
   */
  #getProductForm() {
    const productId = this.dataset.productId;
    if (!productId) return null;

    const sectionElement = this.#section || this.closest('.shopify-section');
    if (!sectionElement) return null;

    const sectionId = sectionElement.id.replace('shopify-section-', '');
    return document.querySelector(
      `#shopify-section-${sectionId} product-form-component[data-product-id="${productId}"]`
    );
  }

  /**
   * Gets the initial quantity from the data attribute
   */
  #getInitialQuantity() {
    this.#currentQuantity = parseInt(this.dataset.initialQuantity || '1') || 1;
    this.#updateButtonText();
  }

  /**
   * Updates the button text to include quantity
   */
  #updateButtonText() {
    const { addToCartButton, quantityDisplay, quantityNumber } = this.refs;

    const available = !addToCartButton.disabled;

    // Update the quantity number
    quantityNumber.textContent = this.#currentQuantity.toString();

    // Show/hide the quantity display based on availability and quantity
    if (available && this.#currentQuantity > 1) {
      quantityDisplay.style.display = 'inline';
    } else {
      quantityDisplay.style.display = 'none';
    }
  }
}

if (!customElements.get('sticky-add-to-cart')) {
  customElements.define('sticky-add-to-cart', StickyAddToCartComponent);
}
