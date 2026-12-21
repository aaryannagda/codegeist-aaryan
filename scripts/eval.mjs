// `npm run eval`: precision, recall and F1 of the matcher on the golden cases, per sensitivity
// mode, with BM25 topic relevance (the default) and the older TF-IDF coverage for comparison.
import { MODES, evaluate, sampleLedger } from '../test/eval-harness.js';

const pct = (x) => `${(x * 100).toFixed(1)}%`.padStart(7);
const verbose = process.argv.includes('--failures');

console.log('relevance mode      cases   conflict P   R      F1    | flag P   R      F1    | aligned');
for (const relevance of ['bm25', 'tfidf']) {
  for (const mode of MODES) {
    const r = evaluate(mode, sampleLedger(), relevance);
    console.log(
      `${relevance.padEnd(9)} ${mode.padEnd(9)} ${String(r.casesPassed).padStart(3)}/${r.cases}  ${pct(r.conflict.precision)} ${pct(r.conflict.recall)} ${pct(r.conflict.f1)} | ${pct(r.flag.precision)} ${pct(r.flag.recall)} ${pct(r.flag.f1)} | ${pct(r.aligned.accuracy)}`
    );
    if ((verbose || mode === 'balanced') && relevance === 'bm25') {
      for (const f of r.failures) console.log(`     #${f.id} ${f.decision} want ${f.gold}, got ${f.predicted}: ${f.text}`);
    }
  }
}
