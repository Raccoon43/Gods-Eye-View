/**
 * About section for the Android app: credit, non-affiliation, license and
 * data attribution. Plain English on purpose: legal and credit text is not
 * translated, so its meaning cannot drift between locales.
 * @module mobile/about
 */

const UPSTREAM_URL = 'https://github.com/bilawalsidhu/gods-eye-view';
const SHELL_PR_URL = `${UPSTREAM_URL}/pull/1127`;
// The port's own list: it also names the sources only the phone uses.
const DATA_SOURCES_URL =
  'https://github.com/Raccoon43/Gods-Eye-View/blob/android/DATA_SOURCES.md';

/**
 * Build the About section.
 * @param {Document} documentRef Document that owns the nodes.
 * @param {string} [licenseText] Full text of the repository LICENSE.
 * @returns {HTMLElement} Section element.
 */
export function buildAboutSection(documentRef, licenseText = '') {
  const section = documentRef.createElement('section');
  section.className = 'key-setup-about';
  section.dataset.about = '';
  const heading = documentRef.createElement('h3');
  // i18n-ignore: credit and license text stay in English, as the LICENSE does.
  heading.textContent = 'About Gods Eye View';
  section.append(heading);
  const paragraph = (...parts) => {
    const p = documentRef.createElement('p');
    for (const part of parts) {
      if (typeof part === 'string') {
        p.append(part);
        continue;
      }
      const a = documentRef.createElement('a');
      a.href = part.href;
      a.textContent = part.text;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      p.append(a);
    }
    section.append(p);
  };
  paragraph(
    'Gods Eye View is an unofficial Android build of ',
    { href: UPSTREAM_URL, text: "God's Eye View" },
    ' by Bilawal Sidhu and Sameh Khamis. It is not made, endorsed or supported by them or by Halfpixel.',
  );
  paragraph(
    'The Android shell builds on ',
    { href: SHELL_PR_URL, text: 'pull request #1127' },
    ' by Razwerkz.',
  );
  paragraph(
    'Live and bundled data belong to their providers and keep their own licenses and terms. See ',
    { href: DATA_SOURCES_URL, text: 'DATA_SOURCES.md' },
    ' for each source. Not for navigation, emergency, medical or investment decisions.',
  );
  if (licenseText) {
    const details = documentRef.createElement('details');
    const summary = documentRef.createElement('summary');
    summary.textContent = 'License'; // i18n-ignore
    const pre = documentRef.createElement('pre');
    pre.className = 'key-setup-about-license';
    pre.textContent = licenseText;
    details.append(summary, pre);
    section.append(details);
  }
  return section;
}
