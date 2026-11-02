/**
 * Scraper Shell 2 client, reduced to event reporting. This spider never asks
 * the shell to solve captchas (PRD §5.2.3: bot checks are recorded, not solved).
 * Without SHELL_URL (started by hand) everything is a no-op.
 *
 *   shell.report('note', { line: 'Very stopped after 3 refused pages' });
 */
const SHELL_URL = (process.env.SHELL_URL || '').replace(/\/$/, '');
const SPIDER = process.env.SHELL_SPIDER || 'pairs_project';

function report(type, data = {}) {
  if (!SHELL_URL) return;
  fetch(`${SHELL_URL}/api/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type, spider: SPIDER, ...data }),
    signal: AbortSignal.timeout(5000),
  }).catch(() => {});
}

module.exports = { enabled: !!SHELL_URL, report };
