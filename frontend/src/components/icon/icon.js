import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Boxes,
  Gift,
  ChartColumn,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  CircleAlert,
  CircleCheck,
  CircleX,
  ClipboardList,
  Clock,
  Component,
  Contact,
  Copy,
  Download,
  Ellipsis,
  Inbox,
  Info,
  Keyboard,
  LayoutDashboard,
  Link,
  LoaderCircle,
  Lock,
  LogOut,
  Mail,
  Menu,
  Minus,
  Monitor,
  Moon,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Pencil,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  Rocket,
  RotateCcw,
  ScanBarcode,
  Search,
  SearchX,
  Server,
  ServerOff,
  Settings,
  ShoppingCart,
  Store,
  Sun,
  Tag,
  Trash2,
  TriangleAlert,
  Truck,
  UserCog,
  Upload,
  UserPlus,
  Users,
  Wallet,
  Wifi,
  WifiOff,
  X,
  createElement,
} from 'lucide';

/**
 * Explicit icon registry. Importing icons individually keeps the bundle to
 * the icons we actually use (Lucide is tree-shakeable). Add new icons here.
 */
const ICONS = {
  'arrow-down': ArrowDown,
  'arrow-left': ArrowLeft,
  'arrow-up': ArrowUp,
  boxes: Boxes,
  'chart-column': ChartColumn,
  check: Check,
  'chevron-down': ChevronDown,
  'chevron-left': ChevronLeft,
  'chevron-right': ChevronRight,
  'chevrons-up-down': ChevronsUpDown,
  'circle-alert': CircleAlert,
  'circle-check': CircleCheck,
  'circle-x': CircleX,
  'clipboard-list': ClipboardList,
  clock: Clock,
  component: Component,
  contact: Contact,
  copy: Copy,
  download: Download,
  ellipsis: Ellipsis,
  inbox: Inbox,
  info: Info,
  keyboard: Keyboard,
  'layout-dashboard': LayoutDashboard,
  link: Link,
  'loader-circle': LoaderCircle,
  lock: Lock,
  'log-out': LogOut,
  mail: Mail,
  menu: Menu,
  minus: Minus,
  monitor: Monitor,
  moon: Moon,
  package: Package,
  'panel-left-close': PanelLeftClose,
  'panel-left-open': PanelLeftOpen,
  pause: Pause,
  pencil: Pencil,
  plus: Plus,
  printer: Printer,
  receipt: Receipt,
  'refresh-cw': RefreshCw,
  rocket: Rocket,
  'rotate-ccw': RotateCcw,
  'scan-barcode': ScanBarcode,
  search: Search,
  'search-x': SearchX,
  server: Server,
  'server-off': ServerOff,
  settings: Settings,
  'shopping-cart': ShoppingCart,
  store: Store,
  sun: Sun,
  tag: Tag,
  'trash-2': Trash2,
  'triangle-alert': TriangleAlert,
  truck: Truck,
  'user-cog': UserCog,
  upload: Upload,
  'user-plus': UserPlus,
  gift: Gift,
  users: Users,
  wallet: Wallet,
  wifi: Wifi,
  'wifi-off': WifiOff,
  x: X,
};

/** @typedef {keyof typeof ICONS} IconName */

/**
 * Renders a Lucide icon as an inline SVG. Icons are decorative
 * (aria-hidden) unless a `label` is given.
 *
 * @param {IconName} name
 * @param {{ size?: number, strokeWidth?: number, className?: string, label?: string }} [options]
 * @returns {SVGElement}
 */
export function icon(name, options = {}) {
  const node = ICONS[name];
  if (!node) throw new Error(`Unknown icon "${name}". Register it in components/icon/icon.js.`);

  const size = options.size ?? 18;
  const svg = createElement(node, {
    width: size,
    height: size,
    'stroke-width': options.strokeWidth ?? 1.75,
  });
  svg.setAttribute('class', ['icon', options.className].filter(Boolean).join(' '));
  svg.setAttribute('focusable', 'false');

  if (options.label) {
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', options.label);
  } else {
    svg.setAttribute('aria-hidden', 'true');
  }
  return svg;
}

/** @param {string} name */
export function hasIcon(name) {
  return Object.hasOwn(ICONS, name);
}
