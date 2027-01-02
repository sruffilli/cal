// Tiny zero-dependency monochrome inline SVG icon helpers (16–18px).
// Uses currentColor stroke so dark/light themes stay crisp without raster emoji.

import { html } from '../vendor/preact.mjs';

function Svg({ size = 18, children, className = '' }) {
  return html`
    <svg
      width=${size}
      height=${size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class="ico ${className}"
    >
      ${children}
    </svg>
  `;
}

export const IconSearch = (size = 18) => html`
  <${Svg} size=${size}>
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  <//>
`;

export const IconBarcode = (size = 18) => html`
  <${Svg} size=${size}>
    <path d="M4 7V5a1 1 0 0 1 1-1h2" />
    <path d="M17 4h2a1 1 0 0 1 1 1v2" />
    <path d="M20 17v2a1 1 0 0 1-1 1h-2" />
    <path d="M7 20H5a1 1 0 0 1-1-1v-2" />
    <path d="M8 8v8" />
    <path d="M12 8v8" />
    <path d="M16 8v8" />
  <//>
`;

export const IconGear = (size = 18) => html`
  <${Svg} size=${size}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
  <//>
`;

export const IconPlus = (size = 18) => html`
  <${Svg} size=${size}>
    <path d="M12 5v14" />
    <path d="M5 12h14" />
  <//>
`;

export const IconClose = (size = 18) => html`
  <${Svg} size=${size}>
    <path d="M18 6 6 18" />
    <path d="m6 6 12 12" />
  <//>
`;

export const IconBack = (size = 18) => html`
  <${Svg} size=${size}>
    <path d="m15 18-6-6 6-6" />
  <//>
`;

export const IconChevronLeft = (size = 16) => html`
  <${Svg} size=${size}>
    <path d="m15 18-6-6 6-6" />
  <//>
`;

export const IconChevronRight = (size = 16) => html`
  <${Svg} size=${size}>
    <path d="m9 18 6-6-6-6" />
  <//>
`;

export const IconChevronDown = (size = 14, className = '') => html`
  <${Svg} size=${size} className=${className}>
    <path d="m6 9 6 6 6-6" />
  <//>
`;

export const IconBookmark = (size = 16) => html`
  <${Svg} size=${size}>
    <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
  <//>
`;

export const IconBolt = (size = 15) => html`
  <${Svg} size=${size}>
    <path d="M13 2 3 14h8l-1 8 10-12h-8l1-8Z" />
  <//>
`;

export const IconTrash = (size = 16) => html`
  <${Svg} size=${size}>
    <path d="M3 6h18" />
    <path d="M8 6V4h8v2" />
    <path d="M6 6l1 14a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-14" />
  <//>
`;

export const IconRefresh = (size = 15) => html`
  <${Svg} size=${size}>
    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
    <path d="M21 3v6h-6" />
  <//>
`;

export const IconCheck = (size = 16) => html`
  <${Svg} size=${size}>
    <path d="M20 6 9 17l-5-5" />
  <//>
`;

export const IconAlert = (size = 15) => html`
  <${Svg} size=${size}>
    <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
    <path d="M12 9v4" />
    <path d="M12 17h.01" />
  <//>
`;

export const IconCloud = (size = 15) => html`
  <${Svg} size=${size}>
    <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />
  <//>
`;

export const IconSunrise = (size = 20) => html`
  <${Svg} size=${size}>
    <path d="M12 3v3" />
    <path d="m5.6 7.6 2.1 2.1" />
    <path d="m18.4 7.6-2.1 2.1" />
    <path d="M3 17h18" />
    <path d="M7 17a5 5 0 0 1 10 0" />
    <path d="M6 21h12" />
  <//>
`;

export const IconUtensils = (size = 20) => html`
  <${Svg} size=${size}>
    <path d="M4 3v7a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2V3" />
    <path d="M6.5 3v18" />
    <path d="M16 3c0 4.5 0 9 3 9v9" />
    <path d="M19 3v9" />
  <//>
`;

export const IconMoon = (size = 20) => html`
  <${Svg} size=${size}>
    <path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z" />
  <//>
`;

export const IconSpark = (size = 20) => html`
  <${Svg} size=${size}>
    <path d="M12 3c.7 3.8 2.2 6.3 6 7-3.8.7-5.3 3.2-6 7-.7-3.8-2.2-6.3-6-7 3.8-.7 5.3-3.2 6-7Z" />
    <path d="M18.5 16.5c.3 1.4.9 2.2 2.3 2.5-1.4.3-2 1.1-2.3 2.5-.3-1.4-.9-2.2-2.3-2.5 1.4-.3 2-1.1 2.3-2.5Z" />
  <//>
`;

export const IconChart = (size = 18) => html`
  <${Svg} size=${size}>
    <path d="M6 20v-6" />
    <path d="M12 20V6" />
    <path d="M18 20v-10" />
  <//>
`;
