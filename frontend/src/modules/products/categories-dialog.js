import { h } from '../../core/dom/h.js';
import { createCategory, listCategories, updateCategory } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { validateText } from '../../core/forms/validators.js';
import { createBadge } from '../../components/badge/badge.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createInput } from '../../components/form/input.js';
import { createCheckbox } from '../../components/form/choice.js';
import { createEmptyState, createErrorState } from '../../components/feedback/empty-state.js';
import { createLoadingRegion } from '../../components/feedback/skeleton.js';
import { createModal } from '../../components/overlay/modal.js';
import { toast } from '../../components/toast/toast.js';
import './products.css';

/**
 * Manage product categories: add, rename, archive and restore.
 * Categories are archived rather than deleted, so products keep their history.
 *
 * @param {{ onChanged: () => void }} options
 * @returns {Promise<string>}
 */
export function openCategoriesDialog({ onChanged }) {
  let changed = false;
  let showArchived = false;
  /** @type {import('../../core/api/resources.js').Category[]} */
  let categories = [];
  /** @type {string | null} */
  let renamingId = null;

  const list = h('ul', { class: 'category-list' });
  const body = h('div', { class: 'category-body' });

  const addInput = createInput({
    label: 'New category',
    placeholder: 'e.g. Drinks',
    autocomplete: 'off',
  });
  const addButton = /** @type {HTMLButtonElement} */ (
    createButton({ label: 'Add category', icon: 'plus', variant: 'primary', type: 'submit' })
  );
  const addForm = h(
    'form',
    {
      class: 'category-add',
      novalidate: true,
      onSubmit: async (/** @type {SubmitEvent} */ event) => {
        event.preventDefault();
        const error = validateText(addInput.getValue(), 'a category name', { max: 60 });
        addInput.setError(error);
        if (error) {
          addInput.focus();
          return;
        }
        setButtonLoading(addButton, true);
        try {
          await createCategory(addInput.getValue().trim());
          addInput.setValue('');
          changed = true;
          await load();
          toast.success('Category added', { duration: 2000 });
        } catch (failure) {
          addInput.setError(describeApiError(failure));
          addInput.focus();
        } finally {
          setButtonLoading(addButton, false);
        }
      },
    },
    addInput.el,
    addButton,
  );

  const archivedToggle = createCheckbox({
    label: 'Show archived categories',
    checked: false,
    onChange: (checked) => {
      showArchived = checked;
      void load();
    },
  });

  /** @param {import('../../core/api/resources.js').Category} category */
  const row = (category) => {
    if (renamingId === category.id) {
      const input = createInput({
        label: `Rename ${category.name}`,
        hideLabel: true,
        value: category.name,
        autocomplete: 'off',
      });
      const commit = async () => {
        const error = validateText(input.getValue(), 'a category name', { max: 60 });
        input.setError(error);
        if (error) {
          input.focus();
          return;
        }
        if (input.getValue().trim() === category.name) {
          renamingId = null;
          render();
          return;
        }
        try {
          await updateCategory(category.id, { name: input.getValue().trim() });
          renamingId = null;
          changed = true;
          await load();
          toast.success('Category renamed', { duration: 2000 });
        } catch (failure) {
          input.setError(describeApiError(failure));
          input.focus();
        }
      };
      input.input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          void commit();
        } else if (event.key === 'Escape') {
          event.stopPropagation();
          renamingId = null;
          render();
        }
      });
      queueMicrotask(() => input.focus());
      return h(
        'li',
        { class: 'category-list__item category-list__item--editing' },
        input.el,
        createButton({
          label: 'Save',
          size: 'sm',
          variant: 'primary',
          onClick: () => void commit(),
        }),
        createButton({
          label: 'Cancel',
          size: 'sm',
          variant: 'ghost',
          onClick: () => {
            renamingId = null;
            render();
          },
        }),
      );
    }

    return h(
      'li',
      { class: ['category-list__item', { 'is-archived': !category.isActive }] },
      h('span', { class: 'category-list__name' }, category.name),
      category.isActive ? null : createBadge({ label: 'Archived', tone: 'neutral' }),
      h(
        'span',
        { class: 'category-list__actions' },
        createButton({
          label: `Rename ${category.name}`,
          icon: 'pencil',
          iconOnly: true,
          variant: 'ghost',
          size: 'sm',
          onClick: () => {
            renamingId = category.id;
            render();
          },
        }),
        createButton({
          label: category.isActive ? `Archive ${category.name}` : `Restore ${category.name}`,
          variant: 'ghost',
          size: 'sm',
          onClick: () => void toggleArchive(category),
        }),
      ),
    );
  };

  /** @param {import('../../core/api/resources.js').Category} category */
  async function toggleArchive(category) {
    try {
      await updateCategory(category.id, { isActive: !category.isActive });
      changed = true;
      await load();
    } catch (failure) {
      toast.error('Could not update the category', { message: describeApiError(failure) });
    }
  }

  function render() {
    if (categories.length === 0) {
      body.replaceChildren(
        createEmptyState({
          icon: 'package',
          title: showArchived ? 'No categories yet' : 'No active categories',
          description: 'Categories group your products so they are easy to find at the till.',
          compact: true,
        }),
      );
      return;
    }
    list.replaceChildren(...categories.map(row));
    body.replaceChildren(list);
  }

  async function load() {
    try {
      categories = await listCategories(showArchived);
      render();
    } catch (failure) {
      body.replaceChildren(
        createErrorState({
          title: 'Could not load categories',
          description: describeApiError(failure),
          onRetry: () => void load(),
          compact: true,
        }),
      );
    }
  }

  body.replaceChildren(createLoadingRegion({ lines: 3, label: 'Loading categories' }));
  void load();

  const modal = createModal({
    title: 'Categories',
    description: 'Group your products. Archive a category to hide it without losing history.',
    content: h('div', { class: 'dialog-form' }, addForm, archivedToggle.el, body),
    footer: createButton({ label: 'Done', variant: 'primary', onClick: () => modal.close('done') }),
    initialFocus: addInput.input,
    onClose: () => {
      if (changed) onChanged();
    },
  });

  return modal.open();
}
