// Tests de la logique vocale de index.html — sans micro ni navigateur.
// Lancement : node tests/voice.test.mjs
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const scriptMatch = html.match(/<script>([\s\S]*)<\/script>/);
if (!scriptMatch) throw new Error('script introuvable dans index.html');
const source = scriptMatch[1];

// --- Stubs DOM ---
function makeEl() {
  const classes = new Set();
  return {
    textContent: '',
    innerHTML: '',
    disabled: false,
    style: {},
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, force) => {
        const on = force === undefined ? !classes.has(c) : !!force;
        if (on) classes.add(c);
        else classes.delete(c);
        return on;
      },
      contains: (c) => classes.has(c),
    },
    addEventListener: () => {},
  };
}

const els = {};
const attrs = new Map();
const doc = {
  getElementById: (id) => (els[id] ||= makeEl()),
  addEventListener: () => {},
  documentElement: {
    setAttribute: (k, v) => attrs.set(k, v),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
  },
};

const store = new Map();
const localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

class FakeSpeechRecognition {
  static instances = [];
  constructor() {
    FakeSpeechRecognition.instances.push(this);
    this.startCount = 0;
    this.stopCount = 0;
    this.running = false;
    this.onstart = null;
    this.onend = null;
    this.onerror = null;
    this.onresult = null;
  }
  start() {
    if (this.running) throw new Error('InvalidStateError');
    this.running = true;
    this.startCount++;
  }
  stop() {
    this.stopCount++;
    fireEnd(this);
  }
}

const spoken = [];
class FakeUtterance {
  constructor(text) {
    this.text = text;
  }
}
const speechSynthesis = {
  speaking: false,
  cancel() {
    this.speaking = false;
  },
  speak(u) {
    this.speaking = true;
    spoken.push(u.text);
    setTimeout(() => {
      this.speaking = false;
      if (u.onend) u.onend();
    }, 50);
  },
};

const win = {
  SpeechRecognition: FakeSpeechRecognition,
  speechSynthesis,
  addEventListener: () => {},
};

const sandbox = {
  window: win,
  document: doc,
  localStorage,
  navigator: {},
  location: { search: '' },
  SpeechSynthesisUtterance: FakeUtterance,
  speechSynthesis,
  setTimeout,
  clearTimeout,
  console,
  URLSearchParams,
  Date,
  Math,
  JSON,
  Function,
};
sandbox.globalThis = sandbox;

const ctx = vm.createContext(sandbox);
vm.runInContext(source, ctx, { filename: 'index.html' });

const run = (code) => vm.runInContext(code, ctx);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fireEnd(rec) {
  rec.running = false;
  if (rec.onend) rec.onend();
}

function fireResult(rec, segments) {
  // segments : [{ t: 'texte', final: bool }]
  const results = segments.map((s) => {
    const r = [{ transcript: s.t }];
    r.isFinal = !!s.final;
    return r;
  });
  results.resultIndex = 0;
  rec.onresult({ resultIndex: 0, results });
}

let passed = 0;
let failed = 0;
function check(name, cond, extra = '') {
  if (cond) {
    passed++;
    console.log('  ✓ ' + name);
  } else {
    failed++;
    console.log('  ✗ ' + name + (extra ? ` — obtenu : ${JSON.stringify(extra)}` : ''));
  }
}

// ---------------------------------------------------------------- tests
console.log('1. Calcul de base');
run('clearAll()');
run('processVoiceCommand("cinq plus trois")');
await sleep(400);
check('« cinq plus trois » → 8', run('expression') === '8', run('expression'));
check('affichage « 5+3 = »', run('expressionEl.textContent') === '5+3 =', run('expressionEl.textContent'));

console.log('2. Enchaînement après un résultat');
run('processVoiceCommand("plus deux")');
await sleep(400);
check('« plus deux » après 8 → 10', run('expression') === '10', run('expression'));
check('affichage « 8+2 = »', run('expressionEl.textContent') === '8+2 =', run('expressionEl.textContent'));
check('historique contient 8+2', run('history[0].expr') === '8+2', run('history[0].expr'));

run('processVoiceCommand("et trois")');
await sleep(400);
check('« et trois » après 10 → 13', run('expression') === '13', run('expression'));

run('processVoiceCommand("au carré")');
await sleep(400);
check('« au carré » après 13 → 169', run('expression') === '169', run('expression'));

console.log('3. Nouvelle phrase pleine = nouveau calcul');
run('processVoiceCommand("deux fois quatre")');
await sleep(400);
check('remplace le résultat → 8', run('expression') === '8', run('expression'));

console.log('4. Sans résultat en cours');
run('clearAll()');
run('processVoiceCommand("plus deux")');
await sleep(400);
check('« plus deux » sans résultat → 2', run('expression') === '2', run('expression'));
run('clearAll()');
run('processVoiceCommand("moins cinq")');
await sleep(400);
check('« moins cinq » sans résultat → -5', run('expression') === '-5', run('expression'));

console.log('5. Micro continu : phrase longue découpée + relance après silence');
run('clearAll()');
run('ttsBusyUntil = 0'); // le TTS des tests précédents est terminé
run('toggleVoice()');
const rec = FakeSpeechRecognition.instances[0];
check('micro démarré', run('wantListening') === true && rec.startCount >= 1, rec.startCount);
if (rec.onstart) rec.onstart();

fireResult(rec, [{ t: 'cinq plus', final: true }]);
await sleep(150);
check('pas de calcul avant la fin de la phrase', run('expression') === '', run('expression'));
check('transcript affiché', els['transcript'].textContent.includes('cinq plus'), els['transcript'].textContent);

const startsBefore = rec.startCount;
fireEnd(rec); // l'engine coupe sur un silence…
await sleep(600);
check('…mais la session redémarre automatiquement', rec.startCount > startsBefore, rec.startCount);

fireResult(rec, [{ t: 'trois', final: true }]); // …et la fin de la phrase arrive après
check('segments accumulés', els['transcript'].textContent.includes('cinq plus trois'), els['transcript'].textContent);
await sleep(1400);
check('phrase longue → 8', run('expression') === '8', run('expression'));
check('micro toujours actif pour enchaîner', run('wantListening') === true);

console.log('6. Écho de la synthèse vocale ignoré');
run('speak("huit")');
fireResult(rec, [{ t: 'dix', final: true }]);
await sleep(1400);
check('« dix » pendant le TTS ne recalcule pas', run('expression') === '8', run('expression'));

console.log('7. Enchaînement direct avec le micro encore ouvert');
fireResult(rec, [{ t: 'plus deux', final: true }]);
await sleep(1400);
check('« plus deux » après 8 → 10', run('expression') === '10', run('expression'));

console.log('8. Arrêt manuel du micro');
run('toggleVoice()');
check('micro arrêté', run('wantListening') === false);

console.log('9. Commandes classiques');
run('clearAll()');
run('processVoiceCommand("effacer")');
check('« effacer » vide tout', run('expression') === '');
run('processVoiceCommand("mode scientifique")');
check('« mode scientifique »', run('currentMode') === 'sci', run('currentMode'));
run('processVoiceCommand("mode basique")');
check('« mode basique »', run('currentMode') === 'basic', run('currentMode'));

console.log(`\n${passed} réussis, ${failed} échoués`);
process.exit(failed ? 1 : 0);
