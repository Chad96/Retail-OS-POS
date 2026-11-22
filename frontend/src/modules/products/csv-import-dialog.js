import { h } from '../../core/dom/h.js';
import { importProductsCsv } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createCheckbox } from '../../components/form/choice.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createModal } from '../../components/overlay/modal.js';
import { toast } from '../../components/toast/toast.js';
import './products.css';

const MAX_BYTES = 2 * 1024 * 1024;

/**
 * Import products from a CSV file. The file is always previewed first: the
 * preview says what would be created and updated, or lists every problem with
 * its line, and nothing is saved until the person confirms.
 *
 * @param {{ onImported: () => void }} options
 * @returns {Promise<string>}
 */
export function openCsvImportDialog({ onImported }) {
  /** @type {string | null} */
  let fileText = null;
  /** True once the current file and options have been previewed successfully. */
  let previewed = false;
  let imported = false;

  const fileInput = /** @type {HTMLInputElement} */ (
    h('input', {
      type: 'file',
      id: 'csv-file',
      class: 'file-input',
      accept: '.csv,text/csv',
      onChange: () => void readFile(),
    })
  );
  const update = createCheckbox({
    label: 'Update products that already exist',
    description:
      'Products are matched by SKU. Name, price, category and barcodes are updated; existing barcodes are kept. Turn this off to only add new products.',
    checked: true,
    onChange: () => invalidate(),
  });
  const result = h('div', { class: 'import-result', 'aria-live': 'polite' });
  const preview = /** @type {HTMLButtonElement} */ (
    createButton({ label: 'Preview', onClick: () => void run(true), disabled: true })
  );
  const confirm = /** @type {HTMLButtonElement} */ (
    createButton({
      label: 'Import products',
      variant: 'primary',
      onClick: () => void run(false),
      disabled: true,
    })
  );

  const setEnabled = () => {
    const ready = fileText !== null;
    preview.disabled = !ready;
    preview.removeAttribute('aria-disabled');
    confirm.disabled = !(ready && previewed);
  };

  function invalidate() {
    previewed = false;
    result.replaceChildren();
    setEnabled();
  }

  async function readFile() {
    fileText = null;
    invalidate();
    const file = fileInput.files?.[0];
    if (!file) return;
    if (file.size > MAX_BYTES) {
      result.replaceChildren(
        createAlert({
          tone: 'danger',
          message: 'That file is larger than 2 MB. Split it into smaller files.',
        }),
      );
      return;
    }
    try {
      fileText = await file.text();
    } catch {
      result.replaceChildren(
        createAlert({ tone: 'danger', message: 'That file could not be read.' }),
      );
    }
    setEnabled();
  }

  /** @param {import('../../core/api/resources.js').ProductImportResult} summary */
  const summaryText = (summary) => {
    const parts = [
      `${summary.created} to create`,
      `${summary.updated} to update`,
      ...(summary.skipped > 0 ? [`${summary.skipped} skipped (SKU already exists)`] : []),
      ...(summary.categoriesCreated > 0
        ? [
            `${summary.categoriesCreated} new ${summary.categoriesCreated === 1 ? 'category' : 'categories'}`,
          ]
        : []),
    ];
    return parts.join(', ');
  };

  /** @param {boolean} dryRun */
  async function run(dryRun) {
    if (fileText === null) return;
    const button = dryRun ? preview : confirm;
    result.replaceChildren();
    setButtonLoading(button, true);
    try {
      const summary = await importProductsCsv(fileText, {
        dryRun,
        updateExisting: update.input.checked,
      });
      if (dryRun) {
        previewed = true;
        result.replaceChildren(
          createAlert({
            tone: 'success',
            message: `Ready to import: ${summaryText(summary)}. Nothing has been saved yet.`,
          }),
        );
      } else {
        imported = true;
        toast.success('Products imported', { message: summaryText(summary), duration: 4000 });
        modal.close('imported');
        return;
      }
    } catch (error) {
      previewed = false;
      result.replaceChildren(renderProblems(error));
    } finally {
      setButtonLoading(button, false);
      setEnabled();
    }
  }

  const modal = createModal({
    title: 'Import products',
    description:
      'Choose a CSV file (export one to see the layout). You will see a preview before anything is saved.',
    size: 'lg',
    content: h(
      'div',
      { class: 'dialog-form' },
      h(
        'div',
        { class: 'file-field' },
        h('label', { class: 'file-field__label', for: 'csv-file' }, 'CSV file'),
        fileInput,
        h(
          'p',
          { class: 'file-field__hint text-muted' },
          'Up to 2,000 products and 2 MB. Excel files must be saved as CSV first.',
        ),
      ),
      update.el,
      result,
    ),
    footer: [
      createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }),
      preview,
      confirm,
    ],
    initialFocus: fileInput,
    onClose: () => {
      if (imported) onImported();
    },
  });
  setEnabled();

  return modal.open();
}

/**
 * A bad file lists each problem with its line; anything else is one message.
 *
 * @param {unknown} error
 */
function renderProblems(error) {
  const rows =
    error instanceof Error && 'details' in error
      ? /** @type {{ rows?: Array<{ line: number, message: string }> }} */ (error.details)?.rows
      : undefined;
  if (!rows || rows.length === 0) {
    return createAlert({ tone: 'danger', message: describeApiError(error) });
  }
  const message = error instanceof Error ? error.message : 'The file has problems.';
  return h(
    'div',
    { class: 'import-problems', role: 'alert' },
    h('p', { class: 'import-problems__title' }, message),
    h(
      'ul',
      { class: 'import-problems__list' },
      rows.map((row) =>
        h('li', null, row.line > 0 ? h('strong', null, `Line ${row.line}: `) : null, row.message),
      ),
    ),
  );
}
