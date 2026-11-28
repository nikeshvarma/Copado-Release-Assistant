'use strict';

/**
 * 6.2: what is done to several files at once - Use feature or Keep target for many, Mark ready for many. Moved out of
 * promotionUi.js; it hands in the open promotion, its files' states and its change signal through create().
 */
const path = require('path');
const W = require('../core/copado/promotionWork');
const P = require('../core/copado/promotion');

function create(o) {
  const vscode = o.vscode;
  const cur = () => o.current();

  /**
   * 6.1: one side whole for several files at once - one question for all of them, naming what each loses. Use feature
   * file skips permission sets, profiles, labels and translations, and says so.
   */
  async function useSideMany(rels, side) {
    const plan = [], skipped = [];
    for (const rel of rels) {
      const e = o.entry(rel);
      if (!e) continue;
      const conflicted = cur().s.read('conflicted', rel) || '';
      if (e.kind === 'copado' || ['copadoOnly', 'copado', 'uploaded'].includes(e.state) || e.revising || (side === 'feature' && W.isUnion(rel, conflicted))) { skipped.push(rel); continue; }
      plan.push({ rel, loss: W.wholeFileLoss(conflicted, side).filter(l => l.lines) });
    }
    if (!plan.length) { vscode.window.showInformationMessage('Nothing to change' + (skipped.length ? ': ' + skipped.map(r => path.basename(r)).join(', ') + (side === 'feature' ? ' \u2013 Use feature file is not offered for permission sets, profiles, labels or translations, nor for files done in Copado.' : ' \u2013 done in Copado already.') : '.')); return; }
    const lines = plan.filter(p => p.loss.length).map(p => '\u2022 ' + path.basename(p.rel) + ': ' + p.loss.length + ' conflict' + (p.loss.length === 1 ? '' : 's') + ', ' + p.loss.reduce((n, l) => n + l.lines, 0) + ' lines of the ' + (side === 'feature' ? 'target' : 'feature') + ' left out');
    if (lines.length || skipped.length) {
      const go = await vscode.window.showWarningMessage((side === 'feature' ? 'Use the feature version of ' : 'Keep the target version of ') + plan.length + ' file' + (plan.length === 1 ? '' : 's') + '?', { modal: true,
        detail: (lines.length ? lines.slice(0, 20).join('\n') + (lines.length > 20 ? '\n\u2022 and ' + (lines.length - 20) + ' more' : '') + '\n\n' : '') +
          (skipped.length ? 'Skipped: ' + skipped.map(r => path.basename(r)).join(', ') + '\n\n' : '') + 'Everything git merged outside the conflicts stays. Reset on a file puts Copado\u2019s file back.' },
        side === 'feature' ? 'Use feature for ' + plan.length : 'Keep target for ' + plan.length);
      if (!go) return;
    }
    const note = side === 'feature' ? 'feature file used' : 'target file kept';
    for (const p of plan) {
      const text = cur().s.read(side === 'feature' ? 'feature' : 'promotion', p.rel);
      if (text == null || P.hasMarkers(text)) continue;
      cur().s.write('resolved', p.rel, text);
      const st = cur().s.load();
      if (st && st.files[p.rel]) { st.files[p.rel].whole = side; cur().s.save(st); }
      o.setState(p.rel, 'resolved', note);
    }
  }

  /** 6.2: Mark ready for several at once - only files with no conflict marker left; the rest named. */
  function acceptMany(rels) {
    const done = [], skipped = [];
    for (const rel of rels) {
      const e = o.entry(rel);
      if (!e || !['review', 'auto', 'code', 'error'].includes(e.state) || P.hasMarkers(cur().s.read('resolved', rel) || '')) { skipped.push(rel); continue; }
      o.setState(rel, 'resolved', e.suggestion ? 'you accepted the suggested merge' : 'accepted');
      done.push(rel);
    }
    if (skipped.length) vscode.window.showInformationMessage(done.length + ' marked ready. Not marked: ' + skipped.map(r => path.basename(r)).join(', ') + ' \u2013 a conflict is left in ' + (skipped.length === 1 ? 'it' : 'them') + ', or ' + (skipped.length === 1 ? 'it is' : 'they are') + ' ready or done already.');
  }

  return { useSideMany, acceptMany };
}

module.exports = { create };
