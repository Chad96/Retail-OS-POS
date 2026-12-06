import { h, replaceChildren } from '../../core/dom/h.js';
import { getBusiness } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { createButton } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createErrorState } from '../../components/feedback/empty-state.js';
import { createLoadingRegion } from '../../components/feedback/skeleton.js';
import { createInput } from '../../components/form/input.js';
import { createSelect } from '../../components/form/select.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { toast } from '../../components/toast/toast.js';
import { createReportNav } from './report-nav.js';
import { PRESETS, presetRange, todayIn } from './report-range.js';
import './reports.css';

/**
 * @typedef {{ branchId?: string, from?: string, to?: string }} ShellParams
 * @typedef {{
 *   panel: (id: string, title: string, content: import('../../core/dom/h.js').Child,
 *           exportFile?: (() => Promise<{ blob: Blob, filename: string }>) | null) => HTMLElement,
 *   tile: (label: string, value: string, hint?: string) => HTMLElement,
 * }} ShellHelpers
 */

/**
 * The shared frame for the report screens after the sales report: the report links, the branch
 * filter (and a period when the report has one), loading and error states, CSV export buttons
 * and a "Print or save as PDF" button. The report itself is worked out by the server; the
 * `draw` function only shows it.
 *
 * @template T
 * @param {{
 *   title: string,
 *   description: string,
 *   active: 'stock' | 'vat' | 'registers',
 *   period: boolean,
 *   fetch: (params: ShellParams) => Promise<T>,
 *   draw: (data: T, helpers: ShellHelpers, params: ShellParams) => import('../../core/dom/h.js').Child,
 *   exportAll?: (params: ShellParams) => Promise<{ blob: Blob, filename: string }>,
 * }} options
 * @returns {import('../../app/page.js').Page}
 */
export function createReportPage(options) {
  return {
    render(outlet, ctx) {
      const { workspace } = ctx.services;
      let destroyed = false;
      let requestId = 0;
      let timeZone = 'Africa/Johannesburg';
      const state = { preset: 'this-month', from: '', to: '', branchId: '' };

      const body = h('div', { class: 'report-body' });
      const alertSlot = h('div', { 'aria-live': 'polite' });

      const params = () => ({
        ...(options.period ? { from: state.from, to: state.to } : {}),
        ...(state.branchId ? { branchId: state.branchId } : {}),
      });

      /** @param {() => Promise<{ blob: Blob, filename: string }>} run */
      async function download(run) {
        try {
          const { blob, filename } = await run();
          const url = URL.createObjectURL(blob);
          const link = h('a', { href: url, download: filename });
          document.body.append(link);
          link.click();
          link.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          toast.success('Export ready', { message: filename, duration: 3000 });
        } catch (error) {
          toast.error('Could not export', { message: describeApiError(error) });
        }
      }

      /** @type {ShellHelpers} */
      const helpers = {
        panel: (id, title, content, exportFile) =>
          h(
            'section',
            { class: 'surface report-panel', 'aria-labelledby': id },
            h(
              'div',
              { class: 'report-panel__head' },
              h('h2', { id, class: 'report-panel__title' }, title),
              exportFile
                ? createButton({
                    label: `Export ${title} (CSV)`,
                    size: 'sm',
                    variant: 'ghost',
                    icon: 'download',
                    onClick: () => void download(exportFile),
                  })
                : null,
            ),
            content,
          ),
        tile: (label, value, hint) =>
          h(
            'div',
            { class: 'report-tile' },
            h('dt', { class: 'report-tile__label' }, label),
            h('dd', { class: 'report-tile__value tabular-nums' }, value),
            hint ? h('dd', { class: 'report-tile__hint text-muted' }, hint) : null,
          ),
      };

      const customDates = h('div', { class: 'report-dates' });
      const fromInput = createInput({ label: 'From', type: /** @type {any} */ ('date') });
      const toInput = createInput({ label: 'To', type: /** @type {any} */ ('date') });
      customDates.append(fromInput.el, toInput.el);
      const syncDates = () => {
        customDates.hidden = state.preset !== 'custom';
        if (state.preset !== 'custom') {
          const range = presetRange(state.preset, todayIn(timeZone));
          state.from = range.from;
          state.to = range.to;
        }
        fromInput.setValue(state.from);
        toInput.setValue(state.to);
      };
      const readCustom = () => {
        state.from = fromInput.getValue();
        state.to = toInput.getValue();
        void load();
      };
      fromInput.input.addEventListener('change', readCustom);
      toInput.input.addEventListener('change', readCustom);

      const preset = createSelect({
        label: 'Period',
        options: PRESETS.map((p) => ({ value: p.value, label: p.label })),
        value: state.preset,
        onChange: (value) => {
          state.preset = value;
          syncDates();
          if (value !== 'custom') void load();
        },
      });
      const branches = workspace.getState().branches;
      const branch = createSelect({
        label: 'Branch',
        options: [
          { value: '', label: branches.length > 1 ? 'All my branches' : 'All branches' },
          ...branches.map((b) => ({ value: b.id, label: b.name })),
        ],
        value: '',
        onChange: (value) => {
          state.branchId = value;
          void load();
        },
      });

      async function load() {
        const id = ++requestId;
        alertSlot.replaceChildren();
        if (options.period) {
          if (!state.from || !state.to) return;
          if (state.from > state.to) {
            alertSlot.append(
              createAlert({ tone: 'danger', message: 'The start date is after the end date.' }),
            );
            return;
          }
        }
        replaceChildren(body, createLoadingRegion({ lines: 6, label: 'Loading report' }));
        try {
          const data = await options.fetch(params());
          if (destroyed || id !== requestId) return;
          replaceChildren(body, options.draw(data, helpers, params()));
        } catch (error) {
          if (destroyed || id !== requestId) return;
          replaceChildren(
            body,
            createErrorState({
              title: 'We could not load the report',
              description: describeApiError(error, 'Check your connection and try again.'),
              onRetry: () => void load(),
            }),
          );
        }
      }

      const actions = h(
        'div',
        { class: 'report-actions' },
        options.exportAll
          ? createButton({
              label: 'Export CSV',
              icon: 'download',
              variant: 'secondary',
              onClick: () => void download(() => /** @type {any} */ (options.exportAll)(params())),
            })
          : null,
        createButton({
          label: 'Print or save as PDF',
          icon: 'printer',
          variant: 'secondary',
          onClick: () => window.print(),
        }),
      );

      outlet.append(
        h(
          'div',
          { class: 'page report-page' },
          createPageHeader({ title: options.title, description: options.description, actions }),
          createReportNav(options.active),
          h(
            'div',
            { class: 'report-filters' },
            options.period ? preset.el : null,
            options.period ? customDates : null,
            branch.el,
          ),
          alertSlot,
          body,
        ),
      );

      if (options.period) {
        getBusiness()
          .then((business) => {
            if (business.timezone) timeZone = business.timezone;
          })
          .catch(() => {})
          .finally(() => {
            if (destroyed) return;
            syncDates();
            void load();
          });
      } else {
        void load();
      }

      return () => {
        destroyed = true;
      };
    },
  };
}
