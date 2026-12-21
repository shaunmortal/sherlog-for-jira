// Inside each frame of the browser demo, before the app's page loads: its resolver calls go to the app's server code
// in the page around it, its links open there, and the frame is as tall as what it holds. As Jira does for Forge.
/* global window, document, ResizeObserver */
const issueKey = new URLSearchParams(window.location.search).get('issue');
window.__sherlogInvoke = (key, payload) => window.parent.sherlog.invoke(key, payload, issueKey);

document.addEventListener('click', (e) => {
  const link = e.target.closest?.('a[href]');
  if (!link) return;
  e.preventDefault();
  window.parent.sherlog.open(link.getAttribute('href'));
});
new ResizeObserver(() => { window.frameElement.style.height = `${document.documentElement.offsetHeight}px`; }).observe(document.documentElement);
