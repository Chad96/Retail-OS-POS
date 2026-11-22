import { h } from '../../core/dom/h.js';
import { icon } from '../../components/icon/icon.js';
import './products.css';

/**
 * A product's picture, or a neutral placeholder when it has none (or when the
 * picture cannot be loaded, for instance because its link has expired).
 *
 * The picture is decorative where it appears beside the product's name, so it
 * has no text alternative of its own; pass `alt` where it stands alone.
 *
 * @param {{
 *   imageUrl: string | null,
 *   size?: 'sm' | 'md' | 'lg',
 *   alt?: string,
 * }} options
 */
export function createProductThumb({ imageUrl, size = 'md', alt = '' }) {
  const placeholder = () =>
    h(
      'span',
      { class: 'thumb__placeholder', ...(alt ? { role: 'img', 'aria-label': alt } : {}) },
      icon('package', { size: size === 'sm' ? 16 : size === 'md' ? 20 : 40 }),
    );

  const wrapper = h('span', { class: ['thumb', `thumb--${size}`] });
  if (!imageUrl) {
    wrapper.append(placeholder());
    return wrapper;
  }

  const image = /** @type {HTMLImageElement} */ (
    h('img', { class: 'thumb__image', src: imageUrl, alt, loading: 'lazy', decoding: 'async' })
  );
  image.addEventListener('error', () => wrapper.replaceChildren(placeholder()), { once: true });
  wrapper.append(image);
  return wrapper;
}
