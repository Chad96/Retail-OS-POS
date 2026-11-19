import { h } from '../../core/dom/h.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { createBadge } from '../../components/badge/badge.js';
import { createButton } from '../../components/button/button.js';
import { createEmptyState } from '../../components/feedback/empty-state.js';
import './pages.css';

/**
 * Builds an honest placeholder page for a module whose functionality is
 * scheduled for a later phase. It states the phase and the planned
 * capabilities instead of showing fake data.
 *
 * @param {{
 *   title: string,
 *   icon: import('../../components/icon/icon.js').IconName,
 *   phase: number,
 *   summary: string,
 *   capabilities: string[],
 * }} details
 * @returns {import('../page.js').Page}
 */
export function createComingSoonPage(details) {
  return {
    render(outlet) {
      outlet.append(
        h(
          'div',
          { class: 'page' },
          createPageHeader({
            title: details.title,
            description: details.summary,
            eyebrow: createBadge({
              label: `Arrives in Phase ${details.phase}`,
              tone: 'accent',
              dot: true,
            }),
          }),
          h(
            'section',
            { class: 'surface coming-soon', 'aria-label': `${details.title} status` },
            createEmptyState({
              icon: details.icon,
              title: 'Not available yet',
              description: `${details.title} is scheduled for Phase ${details.phase} of the RetailOS roadmap. Nothing on this screen stores or shows business data yet.`,
              headingLevel: 'h2',
              actions: createButton({ label: 'Back to dashboard', href: '/', icon: 'arrow-left' }),
            }),
            h(
              'div',
              { class: 'coming-soon__plan' },
              h('h3', { class: 'coming-soon__plan-title' }, 'Planned for this module'),
              h(
                'ul',
                { class: 'coming-soon__list' },
                details.capabilities.map((capability) => h('li', null, capability)),
              ),
            ),
          ),
        ),
      );
    },
  };
}
