import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compileRoutes, createRouter, matchRoute, normalizePath } from './router.js';

const page = (name) => ({ name });

/** @param {Partial<Parameters<typeof createRouter>[0]>} overrides */
function setup(overrides = {}) {
  const onRouteChange = vi.fn();
  const routes = [
    { path: '/', name: 'home', load: async () => ({ default: page('home') }) },
    { path: '/products', name: 'products', load: async () => page('products') },
    { path: '/products/:productId', name: 'product', load: async () => page('product') },
  ];
  const router = createRouter({
    routes,
    notFound: { path: '*', name: 'not-found', load: async () => page('not-found') },
    onRouteChange,
    ...overrides,
  });
  return { router, onRouteChange };
}

describe('route matching', () => {
  const compiled = compileRoutes([
    { path: '/', name: 'home', load: async () => null },
    { path: '/products/:productId', name: 'product', load: async () => null },
    { path: '/a.b', name: 'dot', load: async () => null },
  ]);

  it('matches static and parameterised paths and decodes params', () => {
    expect(matchRoute(compiled, '/')?.route.name).toBe('home');
    expect(matchRoute(compiled, '/products/abc%20123')?.params).toEqual({ productId: 'abc 123' });
  });

  it('ignores trailing slashes and duplicate slashes', () => {
    expect(matchRoute(compiled, '/products/7/')?.params.productId).toBe('7');
    expect(normalizePath('//products//7/')).toBe('/products/7');
  });

  it('escapes regex characters in static segments', () => {
    expect(matchRoute(compiled, '/a.b')?.route.name).toBe('dot');
    expect(matchRoute(compiled, '/axb')).toBeNull();
  });

  it('returns null when nothing matches', () => {
    expect(matchRoute(compiled, '/nope')).toBeNull();
  });
});

describe('createRouter()', () => {
  beforeEach(() => window.history.replaceState(null, '', '/'));
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('resolves the current URL on start, unwrapping default exports', async () => {
    const { router, onRouteChange } = setup();
    await router.start();
    expect(onRouteChange).toHaveBeenCalledWith(
      expect.objectContaining({ page: page('home'), path: '/' }),
    );
    router.destroy();
  });

  it('navigates with pushState and passes params and query', async () => {
    const { router, onRouteChange } = setup();
    await router.start();
    await router.navigate('/products/42?tab=stock');
    expect(window.location.pathname).toBe('/products/42');
    const resolved = onRouteChange.mock.lastCall?.[0];
    expect(resolved.route.name).toBe('product');
    expect(resolved.params).toEqual({ productId: '42' });
    expect(resolved.query.get('tab')).toBe('stock');
    router.destroy();
  });

  it('falls back to the not-found route', async () => {
    const { router, onRouteChange } = setup();
    await router.start();
    await router.navigate('/missing');
    expect(onRouteChange.mock.lastCall?.[0].route.name).toBe('not-found');
    router.destroy();
  });

  it('drops a slow navigation when a newer one started', async () => {
    let releaseSlow = () => {};
    const slow = new Promise((resolve) => {
      releaseSlow = () => resolve(page('slow'));
    });
    const onRouteChange = vi.fn();
    const router = createRouter({
      routes: [
        { path: '/', name: 'home', load: async () => page('home') },
        { path: '/slow', name: 'slow', load: () => slow },
        { path: '/fast', name: 'fast', load: async () => page('fast') },
      ],
      notFound: { path: '*', name: 'nf', load: async () => page('nf') },
      onRouteChange,
    });
    await router.start();
    const slowNav = router.navigate('/slow');
    await router.navigate('/fast');
    releaseSlow();
    await slowNav;
    expect(onRouteChange.mock.lastCall?.[0].route.name).toBe('fast');
    expect(onRouteChange.mock.calls.map((call) => call[0].route.name)).not.toContain('slow');
    router.destroy();
  });

  it('supports guard redirects and cancellation', async () => {
    const { router, onRouteChange } = setup({
      beforeEach: (match) => {
        if (match.route.name === 'product') return '/products';
        if (match.path === '/products' && match.query.get('blocked')) return false;
        return undefined;
      },
    });
    await router.start();
    await router.navigate('/products/1');
    expect(window.location.pathname).toBe('/products');
    expect(onRouteChange.mock.lastCall?.[0].route.name).toBe('products');

    const calls = onRouteChange.mock.calls.length;
    await router.navigate('/products?blocked=1');
    expect(onRouteChange.mock.calls.length).toBe(calls);
    router.destroy();
  });

  it('reports load failures to onError', async () => {
    const onError = vi.fn();
    const router = createRouter({
      routes: [
        { path: '/', name: 'broken', load: () => Promise.reject(new Error('chunk failed')) },
      ],
      notFound: { path: '*', name: 'nf', load: async () => page('nf') },
      onRouteChange: vi.fn(),
      onError,
    });
    await router.start();
    expect(onError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ path: '/' }));
    router.destroy();
  });

  it('intercepts same-origin link clicks but not modified clicks, external or hash links', async () => {
    const { router } = setup();
    await router.start();
    const navigate = vi.spyOn(router, 'navigate');
    // Stop jsdom from attempting real navigations for the links the router
    // deliberately ignores (window listeners run after the router's).
    const blockNavigation = (event) => event.preventDefault();
    window.addEventListener('click', blockNavigation);

    const internal = Object.assign(document.createElement('a'), { href: '/products' });
    const external = Object.assign(document.createElement('a'), { href: 'https://example.com/x' });
    const hash = Object.assign(document.createElement('a'), { href: '#main' });
    const newTab = Object.assign(document.createElement('a'), {
      href: '/products',
      target: '_blank',
    });
    document.body.append(internal, external, hash, newTab);

    const click = (el, init = {}) =>
      el.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init }),
      );

    expect(click(internal)).toBe(false); // default prevented → handled by router
    expect(navigate).toHaveBeenCalledWith('/products');

    navigate.mockClear();
    click(internal, { ctrlKey: true });
    click(external);
    click(hash);
    click(newTab);
    expect(navigate).not.toHaveBeenCalled();
    window.removeEventListener('click', blockNavigation);
    router.destroy();
  });

  it('isActive matches the root exactly and other paths by prefix', async () => {
    const { router } = setup();
    await router.start();
    await router.navigate('/products/9');
    expect(router.isActive('/products')).toBe(true);
    expect(router.isActive('/')).toBe(false);
    expect(router.isActive('/product')).toBe(false);
    router.destroy();
  });
});
