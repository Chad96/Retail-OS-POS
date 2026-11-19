import { h } from '../../core/dom/h.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { createBadge } from '../../components/badge/badge.js';
import { actionSections } from './sections/actions.js';
import { formSections } from './sections/forms.js';
import { overlaySections } from './sections/overlays.js';
import { dataSections } from './sections/data.js';
import './gallery.css';

/**
 * Living component library (development builds only — the route is removed
 * from production bundles). Every reusable component is shown in each of its
 * states so visual and accessibility regressions are easy to spot.
 *
 * @type {import('../../app/page.js').Page}
 */
export default {
  render(outlet) {
    const sections = [
      ...actionSections(),
      ...formSections(),
      ...overlaySections(),
      ...dataSections(),
    ];

    outlet.append(
      h(
        'div',
        { class: 'page' },
        createPageHeader({
          title: 'Component library',
          description:
            'Every reusable UI component in each of its states. Toggle the theme in the top bar to review dark mode.',
          eyebrow: createBadge({ label: 'Development only', tone: 'warning', icon: 'lock' }),
        }),
        h(
          'nav',
          { class: 'gallery-toc', 'aria-label': 'Components' },
          sections.map((section) =>
            h(
              'a',
              { href: `#${section.id}`, class: 'gallery-toc__link', 'data-router-ignore': '' },
              section.title,
            ),
          ),
        ),
        sections.map((section) =>
          h(
            'section',
            { class: 'gallery-section', id: section.id, 'aria-labelledby': `${section.id}-title` },
            h(
              'div',
              { class: 'gallery-section__intro' },
              h('h2', { id: `${section.id}-title` }, section.title),
              h('p', { class: 'text-muted' }, section.description),
            ),
            h('div', { class: 'gallery-section__demo surface' }, section.render()),
          ),
        ),
      ),
    );
  },
};
