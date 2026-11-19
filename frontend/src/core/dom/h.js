/**
 * Tiny DOM builder used by every view and component.
 *
 * Text children always become text nodes and attribute values are set with
 * setAttribute, so user-controlled strings (product names, customer notes,
 * error messages from the API) can never inject markup. Do not reach for
 * `innerHTML` with dynamic data anywhere in the app — use this instead.
 *
 * @example
 *   h('button', { class: ['btn', { 'is-active': active }], onClick: save }, 'Save')
 */

/**
 * @typedef {string | number | Node | null | undefined | false | true | Child[]} Child
 * @typedef {string | Record<string, unknown> | Array<string | Record<string, unknown> | null | undefined | false>} ClassValue
 */

/**
 * @param {string} tag
 * @param {Record<string, unknown> | null} [props]
 * @param {...Child} children
 * @returns {HTMLElement}
 */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  applyProps(el, props ?? {});
  appendChildren(el, children);
  return el;
}

/**
 * Builds a class string from strings, arrays and `{ className: condition }`
 * objects. Falsy entries are skipped.
 *
 * @param {...ClassValue | null | undefined | false} values
 */
export function cx(...values) {
  const classes = [];
  for (const value of values) {
    if (!value) continue;
    if (typeof value === 'string') {
      classes.push(value);
    } else if (Array.isArray(value)) {
      const nested = cx(...value);
      if (nested) classes.push(nested);
    } else if (typeof value === 'object') {
      for (const [name, enabled] of Object.entries(value)) {
        if (enabled) classes.push(name);
      }
    }
  }
  return classes.join(' ');
}

/**
 * Appends children (flattening arrays, skipping null/undefined/booleans).
 *
 * @param {Element | DocumentFragment} parent
 * @param {Child[]} children
 */
export function appendChildren(parent, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false || child === true) continue;
    parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

/**
 * Replaces all children of `parent`.
 *
 * @param {Element} parent
 * @param {...Child} children
 */
export function replaceChildren(parent, ...children) {
  parent.replaceChildren();
  appendChildren(parent, children);
}

let idCounter = 0;

/** Returns a document-unique id for label/aria wiring. */
export function uniqueId(prefix = 'ui') {
  idCounter += 1;
  return `${prefix}-${idCounter}`;
}

/**
 * @param {HTMLElement} el
 * @param {Record<string, unknown>} props
 */
function applyProps(el, props) {
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;

    if (key === 'class') {
      const className = cx(/** @type {ClassValue} */ (value));
      if (className) el.className = className;
    } else if (key === 'dataset') {
      for (const [dataKey, dataValue] of Object.entries(/** @type {object} */ (value))) {
        if (dataValue !== undefined && dataValue !== null) el.dataset[dataKey] = String(dataValue);
      }
    } else if (key === 'style' && typeof value === 'object') {
      for (const [prop, styleValue] of Object.entries(value)) {
        if (styleValue === undefined || styleValue === null) continue;
        if (prop.startsWith('--')) el.style.setProperty(prop, String(styleValue));
        else el.style[/** @type {any} */ (prop)] = String(styleValue);
      }
    } else if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), /** @type {EventListener} */ (value));
    } else if (value === true) {
      el.setAttribute(key, '');
    } else {
      el.setAttribute(key, String(value));
    }
  }
}
