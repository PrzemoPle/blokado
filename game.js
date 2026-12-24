// Trwały zapis na urządzeniu (localStorage). Gdy niedostępny (tryb prywatny), wartości
// żyją w pamięci do zamknięcia strony - przełączanie partii czyta je z powrotem.
const memStore = {};
const store = {
  get(k, d){ try{ const v = k in memStore ? memStore[k] : localStorage.getItem('blokado:'+k); return v === null ? d : JSON.parse(v); }catch(e){ return d; } },
  set(k, v){ const s = JSON.stringify(v); try{ localStorage.setItem('blokado:'+k, s); delete memStore[k]; }catch(e){ memStore[k] = s; } }
};

let lang = store.get('lang', null) || (navigator.language||'en').slice(0,2);
if(!['pl','en','de','fr'].includes(lang)) lang = 'en';
function t(key){ return I18N[lang][key]; }

function applyLang(){
  document.documentElement.lang = lang;
  document.querySelectorAll('[data-i18n]').forEach(el=>{ el.innerHTML = t(el.dataset.i18n); });
  document.querySelectorAll('.lang-btn').forEach(b=>b.classList.toggle('active', b.dataset.lang===lang));
  if(currentLayoutIdx !== null){ setLayoutLabel(); updateRunInfo(); }
  updateDailyCard();
  if(pieces && pieces.length) renderTray();
}

// ================= Stałe =================
const N = 9;
const COLORS = ['#FF6B6B','#FFC145','#4ECDC4','#5AA9E6','#B388EB','#9BDE7E'];
const MONO_BONUS = 25, GOLD_BONUS = 15, STAR_BONUS = 10, BOMB_PER_CELL = 2;
const MAX_TOKENS = 3, BAR_MAX = 3;
const MONO_MIN = 7;                      // tyle pól jednego koloru w linii ładuje pasek
// Trudność. Wartości dobrane symulatorem (testy/symulacja.mjs) - po zmianie puść go ponownie.
const DAILY_TRAYS = 30;                  // długość wyzwania dnia; liczba jest też w tekstach (modeDailyD)
const LEVEL_TRAYS = 10, MAX_LEVEL = 20;  // co tyle tacek rośnie poziom: więcej dużych klocków, mniej małych
const BIG_LEVEL = 5;                     // od tego poziomu na tacce mogą być dwa duże klocki (6+ pól), wcześniej jeden
const FAIR_LEVELS = 4, MAX_DEALS = 30;   // do tego poziomu tacka zawsze da się ułożyć (tyle prób losowania)

const SHAPES = [
  {cells:[[0,0]], w:1},
  {cells:[[0,0],[0,1]], w:3},
  {cells:[[0,0],[1,0]], w:3},
  {cells:[[0,0],[0,1],[0,2]], w:3},
  {cells:[[0,0],[1,0],[2,0]], w:3},
  {cells:[[0,0],[0,1],[0,2],[0,3]], w:2},
  {cells:[[0,0],[1,0],[2,0],[3,0]], w:2},
  {cells:[[0,0],[0,1],[0,2],[0,3],[0,4]], w:1},
  {cells:[[0,0],[1,0],[2,0],[3,0],[4,0]], w:1},
  {cells:[[0,0],[0,1],[1,0],[1,1]], w:3},
  {cells:[[0,0],[0,1],[0,2],[1,0],[1,1],[1,2],[2,0],[2,1],[2,2]], w:1},
  {cells:[[0,0],[1,0],[1,1]], w:2},
  {cells:[[0,1],[1,0],[1,1]], w:2},
  {cells:[[0,0],[0,1],[1,1]], w:2},
  {cells:[[0,0],[0,1],[1,0]], w:2},
  {cells:[[0,0],[1,0],[2,0],[2,1],[2,2]], w:1},
  {cells:[[0,0],[0,1],[1,0],[1,1],[2,0],[2,1]], w:1},
  {cells:[[0,0],[0,1],[0,2],[1,0],[1,1],[1,2]], w:1},
];

const LAYOUTS = [
  {stones:[], stars:[]},
  {stones:[], stars:[[2,2],[2,6],[6,2],[6,6]]},
  {stones:[[0,0],[0,8],[8,0],[8,8]], stars:[[4,4]]},
  {stones:[[4,4]], stars:[[0,4],[8,4],[4,0],[4,8]]},
  {stones:[[2,4],[6,4]], stars:[[4,2],[4,6]]},
];

function mulberry32(a){
  return function(){
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function dateSeed(d){ return d.getFullYear()*10000 + (d.getMonth()+1)*100 + d.getDate(); }
function todaySeed(){ return dateSeed(new Date()); }
function dayBefore(seed){ return dateSeed(new Date(Math.floor(seed/10000), Math.floor(seed/100)%100 - 1, seed%100 - 1)); }
// Plansze wyzwania idą po kolei: numer dnia modulo liczba plansz.
function dailyLayout(seed){
  return Math.round(Date.UTC(Math.floor(seed/10000), Math.floor(seed/100)%100 - 1, seed%100) / 864e5) % LAYOUTS.length;
}
// Data rozgrywanego wyzwania. Bierzemy ją z ziarna, nie z zegara - partia zaczęta
// przed północą to nadal wczorajsze rozdanie.
function dailyDateStr(seed){
  const s = String(seed || dailySeed || todaySeed());
  return s.slice(6,8) + '.' + s.slice(4,6) + '.' + s.slice(0,4);
}
// Tryb dzienny: osobne ziarno dla każdej tacki i każdego lodu. Przelosowanie rozdania
// albo pozycja lodu zależą od planszy gracza, więc wspólny strumień RNG rozjeżdżałby
// kolejne rozdania między graczami - tak rozjazd nie wychodzi poza jedną tackę.
function dailyRng(salt){ return mulberry32(dailySeed*1000 + salt); }

// ================= Stan =================
// v0.7.0 zmieniła zasady, więc rekordy liczą się od nowa. Stare zostają pod kluczem 'best'.
const BEST_KEY = 'best2';
let board, stars, score, best = Object.assign({simple:0, advanced:0, daily:0}, store.get(BEST_KEY, {})), streak = 0;
let pieces = [], dragging = null, gameOver = false, mode = null, rng = Math.random;
let rotTokens, monoCharge, bombReady, refillCount, currentLayoutIdx = null, dailySeed = 0;
let stats = newStats(); // do podsumowania po grze
let practice = false; // powtórka wyzwania dnia: bez rekordu, rankingu i dni z rzędu
let startBest = 0; // rekord sprzed tej partii - tylko jego pobicie to "nowy rekord"
let tutorialSeen = store.get('tutorialSeen', false);

const boardEl = document.getElementById('board');
const trayEl = document.getElementById('tray');
const ghostEl = document.getElementById('drag-ghost');
const scoreEl = document.getElementById('score');
const bestEl = document.getElementById('best');
const overlay = document.getElementById('overlay');
const bombSlot = document.getElementById('bomb-slot');
const segs = document.querySelectorAll('.seg');
const menuEl = document.getElementById('menu');
const tutEl = document.getElementById('tut');

function newStats(){ return {lines:0, maxStreak:0}; }

// ================= Wyzwanie dnia =================
// Jedna punktowana próba na dzień. Dziennik: wynik ostatniej próby, dni z rzędu
// i data (ziarno) ostatniego zagranego wyzwania.
let dailyLog = store.get('daily', null);
if(!dailyLog){
  // Pierwsze uruchomienie v0.7.1: dawny rekord dzienny powstał bez limitu tacek.
  dailyLog = {result:null, streak:0, best:0, last:0};
  best.daily = 0;
  store.set('daily', dailyLog); store.set(BEST_KEY, best);
}
function playedToday(){ return !!dailyLog.result && dailyLog.result.seed === todaySeed(); }
function dayStreak(){
  const today = todaySeed();
  return dailyLog.last === today || dailyLog.last === dayBefore(today) ? dailyLog.streak : 0;
}
function dailyDone(){ return mode === 'daily' && refillCount >= DAILY_TRAYS && pieces.every(p=>p.used); }
function recordDaily(r){
  const L = store.get('daily', null) || dailyLog; // druga karta mogła już zapisać wynik
  if(L.last !== r.seed){
    L.streak = L.last === dayBefore(r.seed) ? L.streak + 1 : 1;
    L.best = Math.max(L.best, L.streak);
    L.last = r.seed;
    L.result = r;
  }
  dailyLog = L;
  store.set('daily', L);
}
// Próba porzucona przed północą liczy się z wynikiem, na którym stanęła.
function settleDaily(){
  if(mode === 'daily' && board && !gameOver) return; // otwarta partia - można ją dokończyć
  const s = readSlot('saveDaily');
  if(!s || s.dailySeed === todaySeed()) return;
  store.set('saveDaily', null);
  if(s.practice || !s.score) return;
  recordDaily({seed:s.dailySeed, score:s.score, trays:s.refillCount, done:false});
  submitScore('daily', s.score);
}
function openDaily(){
  settleDaily();
  const s = readSlot('saveDaily');
  if(s && !s.practice && restoreGame(s)) continueGame();
  else if(playedToday()) showDailyResult();
  else startMode('daily');
}
// Dzisiejszy wynik zamiast nowej gry. Trwająca inna partia czeka w swoim zapisie.
function showDailyResult(){
  mode = 'daily'; practice = false; gameOver = true; dailySeed = dailyLog.result.seed;
  showResult(dailyLog.result);
}
function updateDailyCard(){
  const s = readSlot('saveDaily'), days = dayStreak();
  let txt = t('modeDailyD');
  if(s && !s.practice && s.score > 0) txt = t('dailyRun')(s.score, s.refillCount + '/' + DAILY_TRAYS);
  else if(playedToday()) txt = t('dailyToday')(dailyLog.result.score);
  if(days > 0) txt += ' ' + t('days') + ': ' + days + '.';
  document.getElementById('daily-desc').textContent = txt;
}

// ================= Dotyk: blokada zoomu / lupki (iOS) =================
document.addEventListener('gesturestart', e => e.preventDefault(), {passive:false});
document.addEventListener('gesturechange', e => e.preventDefault(), {passive:false});
['touchstart','touchmove'].forEach(evt => {
  document.addEventListener(evt, e => {
    if(e.target.closest && e.target.closest('button,a')) return;
    if(dragging || e.touches.length > 1 || (e.target.closest && e.target.closest('#board,#tray,#bomb-slot,#powerbar-row'))) e.preventDefault();
  }, {passive:false});
});
let lastTouchEnd = 0;
document.addEventListener('touchend', e => {
  const now = Date.now();
  if(now - lastTouchEnd < 350 && !(e.target.closest && e.target.closest('button,a'))) e.preventDefault();
  lastTouchEnd = now;
}, {passive:false});

// ================= Dźwięk =================
let audioCtx = null, muted = store.get('muted', false);
document.body.classList.toggle('muted', muted);
document.querySelectorAll('.mute-btn').forEach(b => b.addEventListener('click', () => {
  muted = !muted;
  document.body.classList.toggle('muted', muted);
  store.set('muted', muted);
  if(!muted) sndUi();
}));
// iOS/Safari: odblokuj Web Audio przy pierwszym dotknięciu, żeby pierwszy klik w menu był słyszalny
function unlockAudio(){
  try{ const ctx = ac(); if(!ctx) return; const b = ctx.createBuffer(1,1,22050); const s = ctx.createBufferSource(); s.buffer = b; s.connect(ctx.destination); s.start(0); }catch(e){}
  document.removeEventListener('pointerdown', unlockAudio, true);
}
document.addEventListener('pointerdown', unlockAudio, true);
function ac(){
  const AC = window.AudioContext || window.webkitAudioContext;
  if(!AC) return null;
  if(!audioCtx){ try{ audioCtx = new AC(); }catch(e){ return null; } }
  if(audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}
function tone(freq, delay, dur, type, vol){
  if(muted) return;
  const ctx = ac();
  if(!ctx) return;
  const t0 = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type; osc.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(vol, t0 + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g); g.connect(ctx.destination);
  osc.start(t0); osc.stop(t0 + dur + 0.05);
}
function sndPick(){ tone(430 + Math.random()*40, 0, .06, 'triangle', .10); }
function sndPlace(){ const f = 300 + Math.random()*50; tone(f,0,.09,'triangle',.22); tone(f*1.5,.015,.07,'sine',.10); }
function sndBad(){ tone(160, 0, .12, 'sawtooth', .06); }
function sndRotate(){ tone(660, 0, .05, 'square', .06); }
function sndToken(){ tone(880,0,.12,'sine',.2); tone(1174.66,.1,.18,'sine',.18); }
function sndStar(){ tone(1760, 0, .15, 'sine', .12); }
function sndGold(){ tone(1318.5,0,.12,'sine',.15); tone(1567.98,.08,.16,'sine',.13); }
function sndIce(){ tone(2200,0,.05,'square',.07); tone(1800,.04,.05,'square',.06); }
function sndBomb(){ tone(90,0,.35,'sawtooth',.3); tone(60,.05,.4,'square',.22); tone(45,.1,.5,'sine',.25); }
function sndClear(nLines, mono){
  const base = [523.25, 659.25, 783.99, 1046.5, 1318.5];
  const count = Math.min(nLines + 1, 5);
  for(let i=0;i<count;i++){ tone(base[i], i*0.07, .22, 'sine', .22); tone(base[i]/2, i*0.07, .22, 'triangle', .08); }
  if(mono){ tone(1567.98, count*0.07+.05, .3,'sine',.18); tone(2093.0, count*0.07+.13, .35,'sine',.14); }
}
function sndGameOver(){ [392,329.63,261.63,196].forEach((f,i)=>{ tone(f,i*0.18,.3,'sine',.18); tone(f/2,i*0.18,.3,'triangle',.07); }); }
function sndWin(){ [523.25,659.25,783.99,1046.5].forEach((f,i)=>{ tone(f,i*0.12,.28,'sine',.2); tone(f/2,i*0.12,.28,'triangle',.08); }); }
function sndUi(){ tone(620,0,.05,'triangle',.16); tone(930,.03,.06,'sine',.09); }

// ================= Menu / tryby =================
document.querySelectorAll('.lang-btn').forEach(b=>{
  b.addEventListener('click', ()=>{ lang = b.dataset.lang; store.set('lang', lang); sndUi(); applyLang(); });
});
document.querySelectorAll('.mode-card').forEach(b=>{
  b.addEventListener('click', ()=>{
    sndUi();
    const m = b.dataset.mode;
    if(!tutorialSeen){
      showTutorial(()=>{ tutorialSeen = true; store.set('tutorialSeen', true); openMode(m); });
    } else openMode(m);
  });
});
document.getElementById('howto-btn').addEventListener('click', ()=>{ sndUi(); showTutorial(null); });
document.getElementById('menu-btn').addEventListener('click', ()=>{ sndUi(); overlay.classList.remove('show'); showMenu(); });
document.getElementById('to-menu').addEventListener('click', ()=>{ sndUi(); overlay.classList.remove('show'); showMenu(); });
document.getElementById('continue-btn').addEventListener('click', ()=>{ sndUi(); continueGame(); });

function continueGame(){ menuEl.classList.remove('show'); saveGame(); checkGameOver(); }
function openMode(m){
  if(m === 'daily'){ openDaily(); return; }
  const s = readSlot('save');
  if(s && s.score > 0) askNewGame(m, s); else startMode(m);
}

// Tryb prosty i zaawansowany mają wspólny zapis, więc nowa gra kasuje trwającą - pytamy,
// zanim to zrobimy. Wyzwanie dnia ma własny, bo próba jest jedna.
const confirmEl = document.getElementById('confirm');
let pendingMode = null;
function askNewGame(m, s){
  pendingMode = m;
  document.getElementById('confirm-text').textContent = t('confirmText')(t({simple:'modeSimple', advanced:'modeAdv'}[s.mode]), s.score);
  confirmEl.classList.add('show');
}
document.getElementById('confirm-continue').addEventListener('click', ()=>{ sndUi(); confirmEl.classList.remove('show'); resumeSlot('save'); });
document.getElementById('confirm-new').addEventListener('click', ()=>{ sndUi(); confirmEl.classList.remove('show'); startMode(pendingMode); });
document.getElementById('confirm-cancel').addEventListener('click', ()=>{ sndUi(); confirmEl.classList.remove('show'); });

function showMenu(){
  cancelDrag();
  clearTimeout(overTimer);
  saveGame();
  settleDaily();
  if(!mode || gameOver) loadSave(); // skończona partia ustępuje drugiej, jeśli czeka w zapisie
  updateDailyCard();
  document.getElementById('continue-btn').classList.toggle('show', !!(mode && board && !gameOver));
  menuEl.classList.add('show');
}

function startMode(m){
  mode = m; practice = false;
  menuEl.classList.remove('show');
  newGame();
}

// ================= Samouczek =================
let tutStep = 0, tutDone = null;
function tutVisual(i){
  const v = document.getElementById('tut-vis');
  v.innerHTML = '';
  if(i===0){
    for(let k=0;k<5;k++){
      const d = document.createElement('div');
      d.className = 'tv-cell' + (k===4 ? ' ghosty' : ' pulse');
      d.style.background = COLORS[k];
      d.style.animationDelay = (k*0.1)+'s';
      v.appendChild(d);
    }
  } else if(i===1){
    const mini = document.createElement('div');
    mini.className = 'tv-mini';
    [[1,'#5AA9E6'],[0,''],[1,'#5AA9E6'],[1,'#5AA9E6']].forEach(([f,c])=>{
      const d = document.createElement('div');
      if(f) d.style.background = c; else d.style.visibility='hidden';
      mini.appendChild(d);
    });
    v.appendChild(mini);
    const arr = document.createElement('div');
    arr.className = 'tv-icon'; arr.innerHTML = '&#8635;';
    arr.style.color = 'var(--c4)';
    v.appendChild(arr);
    for(let k=0;k<3;k++){
      const tk = document.createElement('div');
      tk.className = 'tv-cell'; tk.innerHTML = '&#8635;';
      tk.style.background = 'var(--c4)'; tk.style.fontSize='14px';
      v.appendChild(tk);
    }
  } else if(i===2){
    for(let k=0;k<4;k++){
      const d = document.createElement('div');
      d.className = 'tv-cell pulse';
      d.style.background = '#4ECDC4';
      d.style.animationDelay = (k*0.1)+'s';
      v.appendChild(d);
    }
    const b = document.createElement('div');
    b.className = 'tv-icon'; b.textContent = '\u{1F4A3}';
    v.appendChild(b);
  } else {
    [['\u2605','var(--slot)'],['','#FFC145'],['\u26A1','#7FB8D8'],['','var(--stone)']].forEach(([ic,c],k)=>{
      const d = document.createElement('div');
      d.className = 'tv-cell';
      d.style.background = c; d.textContent = ic;
      if(k===1) d.style.boxShadow = 'inset 0 0 8px 3px rgba(255,255,255,.7)';
      v.appendChild(d);
    });
  }
}
function renderTutStep(){
  const slides = t('tut');
  tutVisual(tutStep);
  document.getElementById('tut-title').innerHTML = slides[tutStep].title;
  document.getElementById('tut-text').innerHTML = slides[tutStep].text;
  const dots = document.getElementById('tut-dots');
  dots.innerHTML = '';
  slides.forEach((_,i)=>{
    const d = document.createElement('div');
    d.className = 'dot' + (i===tutStep ? ' on' : '');
    dots.appendChild(d);
  });
  const last = tutStep === slides.length-1;
  document.getElementById('tut-next').textContent = last ? (tutDone ? t('play') : t('done')) : t('next');
  document.getElementById('tut-skip').textContent = t('skip');
  document.getElementById('tut-skip').style.visibility = last ? 'hidden' : 'visible';
}
function showTutorial(onDone){
  tutStep = 0; tutDone = onDone;
  renderTutStep();
  tutEl.classList.add('show');
}
function closeTutorial(){
  tutEl.classList.remove('show');
  if(tutDone){ const f = tutDone; tutDone = null; f(); }
}
document.getElementById('tut-next').addEventListener('click', ()=>{
  sndUi();
  if(tutStep < t('tut').length-1){ tutStep++; renderTutStep(); }
  else { tutorialSeen = true; store.set('tutorialSeen', true); closeTutorial(); }
});
document.getElementById('tut-skip').addEventListener('click', ()=>{ sndUi(); tutorialSeen = true; store.set('tutorialSeen', true); closeTutorial(); });

// ================= Gra =================
function setLayoutLabel(){
  document.getElementById('layout-name').textContent =
    t(practice ? 'practice' : 'board') + ': ' + t('layouts')[currentLayoutIdx] + (mode==='daily' ? ' (' + dailyDateStr() + ')' : '');
}

function newGame(){
  clearTimeout(overTimer);
  dailySeed = todaySeed();
  rng = Math.random; // wyzwanie dnia losuje z ziarna per tacka (refillTray)
  let layoutIdx;
  if(mode === 'simple') layoutIdx = 0;
  else if(mode === 'advanced') layoutIdx = 1 + Math.floor(rng()*(LAYOUTS.length-1));
  else layoutIdx = dailyLayout(dailySeed);
  currentLayoutIdx = layoutIdx;
  const layout = LAYOUTS[layoutIdx];
  setLayoutLabel();

  board = Array.from({length:N}, () => Array(N).fill(null));
  layout.stones.forEach(([r,c])=>{ board[r][c] = {t:'stone'}; });
  stars = new Set(layout.stars.map(([r,c])=>r+','+c));

  score = 0; streak = 0; pieces = []; gameOver = false; startBest = best[mode]; stats = newStats();
  rotTokens = MAX_TOKENS; monoCharge = 0; bombReady = false; refillCount = 0;
  drawScore();
  boardEl.classList.remove('dim');
  updateTokens(); updateBar();
  renderBoard();
  traySig = '';
  refillTray();
  overlay.classList.remove('show');
  saveGame();
}

// Od 10 000 punktów cyfry się zmniejszają, inaczej nagłówek nie mieści się na telefonie.
function drawScore(){
  scoreEl.textContent = score; bestEl.textContent = best[mode];
  scoreEl.closest('.scores').classList.toggle('long', Math.max(score, best[mode]) >= 10000);
}
function updateScore(add){
  score += add;
  if(add > 0){ scoreEl.classList.remove('bump'); void scoreEl.offsetWidth; scoreEl.classList.add('bump'); }
  if(!practice && score > best[mode]){ best[mode] = score; store.set(BEST_KEY, best); }
  drawScore();
}

// Pod logo: poziom trudności (w wyzwaniu numer tacki) i trwająca seria (linie ruch po ruchu).
function updateRunInfo(){
  const el = document.getElementById('run-info');
  el.textContent = mode === 'daily' ? t('tray') + ' ' + refillCount + '/' + DAILY_TRAYS : t('level') + ' ' + level();
  if(streak >= 2){
    const b = document.createElement('b');
    b.textContent = t('streak') + ' x' + streak;
    el.append(' ', b);
  }
}

// Remis i pierwsza gra w życiu (rekord 0) to nie jest pobicie rekordu.
function isNewRecord(){ return !practice && startBest > 0 && score > startBest; }

function updateTokens(gained){
  for(let i=0;i<MAX_TOKENS;i++){
    const el = document.getElementById('tok'+i);
    el.classList.toggle('on', i < rotTokens);
    if(gained && i === rotTokens-1){ el.classList.remove('gain'); void el.offsetWidth; el.classList.add('gain'); }
  }
}

function updateBar(){
  segs.forEach((s,i)=> s.classList.toggle('full', i < monoCharge));
  bombSlot.classList.toggle('ready', bombReady);
}

function renderBoard(){
  boardEl.innerHTML = '';
  for(let r=0;r<N;r++)for(let c=0;c<N;c++){
    const d = document.createElement('div');
    d.className = 'cell';
    const v = board[r][c];
    if(v){
      if(v.t === 'stone') d.classList.add('stone');
      else{
        d.classList.add('filled');
        d.style.background = v.color;
        if(v.kind === 'g') d.classList.add('gold');
        if(v.kind === 'i'){ d.classList.add('ice'); if(v.hp === 1) d.classList.add('cracked'); }
      }
    } else if(stars.has(r+','+c)) d.classList.add('star');
    boardEl.appendChild(d);
  }
}

function cellAt(r,c){ return boardEl.children[r*N+c]; }

function rotateCells(cells){
  const maxR = Math.max(...cells.map(x=>x[0]));
  return cells.map(([r,c])=>[c, maxR - r]);
}

// Poziom zależy tylko od numeru tacki, więc w wyzwaniu dnia jest taki sam dla wszystkich.
function level(){ return Math.min(MAX_LEVEL, 1 + Math.floor(Math.max(0, refillCount-1) / LEVEL_TRAYS)); }
function shapeWeight(s, lvl){
  if(s.cells.length >= 5) return s.w * (1 + (lvl-1)*0.5);
  if(s.cells.length <= 2) return s.w * Math.max(0.25, 1 - (lvl-1)*0.15);
  return s.w;
}
function pickShape(){
  const lvl = level();
  let x = rng() * SHAPES.reduce((sum, s) => sum + shapeWeight(s, lvl), 0);
  for(const s of SHAPES){ x -= shapeWeight(s, lvl); if(x < 0) return s; }
  return SHAPES[SHAPES.length-1];
}

function genPiece(){
  const shape = pickShape();
  const goldIdx = (rng() < 0.12) ? Math.floor(rng()*shape.cells.length) : -1;
  return { cells: shape.cells.map(x=>x.slice()), color: COLORS[Math.floor(rng()*COLORS.length)],
           used:false, rotUnlocked:false, goldIdx };
}

function refillTray(){
  const prevLevel = level();
  refillCount++;
  if(mode === 'daily') rng = dailyRng(refillCount*2);
  // Do FAIR_LEVELS tacka da się ułożyć w całości w jakiejś kolejności, więc wczesna przegrana
  // wynika z decyzji gracza, nie z losu. Dalej (i gdy plansza jest zbyt pełna) wystarczy, że
  // pasuje choć jeden klocek - z gwarancją do końca gra planującego nigdy się nie kończyła.
  // Wyzwanie dnia nie ma gwarancji: przelosowania zależą od planszy gracza, a rozdanie
  // ma być jak najczęściej takie samo dla wszystkich.
  const fair = mode !== 'daily' && level() <= FAIR_LEVELS;
  let fallback = null;
  for(let i=0; i < (fair ? MAX_DEALS : 5); i++){
    pieces = dealTray();
    if(!pieces.some(p=>fitsAnywhereCells(p.cells))) continue;
    if(!fallback) fallback = pieces;
    if(!fair || traySolvable(board, pieces.map(p=>p.cells))){ fallback = pieces; break; }
  }
  if(fallback) pieces = fallback;
  if(mode !== 'simple' && refillCount % 4 === 0) spawnIce();
  renderTray();
  updateRunInfo();
  if(refillCount > 1 && level() > prevLevel){
    const br = boardEl.getBoundingClientRect();
    showFloatText({clientX: br.left + br.width/2 - 50, clientY: br.top + br.height/2 + 60}, t('level') + ' ' + level() + '!', 'lvl');
    sndStar();
  }
}

// Trzy klocki, w tym najwyżej jeden duży (6+ pól), a od BIG_LEVEL dwa.
function dealTray(){
  const tray = [];
  let bigLeft = level() >= BIG_LEVEL ? 2 : 1;
  for(let k=0;k<3;k++){
    let pc, guard = 0;
    do{ pc = genPiece(); guard++; } while(bigLeft === 0 && pc.cells.length >= 6 && guard < 30);
    if(pc.cells.length >= 6) bigLeft--;
    tray.push(pc);
  }
  return tray;
}

// Czy klocki da się ułożyć wszystkie, w dowolnej kolejności, bez obracania, licząc linie
// czyszczone po drodze? Przeszukiwanie z limitem kroków - po jego przekroczeniu zakładamy,
// że tak (dzieje się to na luźnych planszach, gdzie ułożenie prawie na pewno istnieje).
function traySolvable(b, list){
  // 0 puste, 1 zwykły blok, 2 kamień, 3 lód do dwóch czyszczeń
  const start = new Uint8Array(N*N);
  for(let r=0;r<N;r++)for(let c=0;c<N;c++){
    const v = b[r][c];
    start[r*N+c] = !v ? 0 : v.t === 'stone' ? 2 : (v.kind === 'i' && v.hp > 1) ? 3 : 1;
  }
  let steps = 0;
  const search = (g, left) => {
    if(!left.length) return true;
    for(let i=0;i<left.length;i++){
      const cells = left[i], rest = left.filter((_,j)=>j!==i);
      for(let r=0;r<N;r++)for(let c=0;c<N;c++){
        if(!cells.every(([a,d])=> r+a<N && c+d<N && g[(r+a)*N+c+d] === 0)) continue;
        if(!rest.length || ++steps > 6000) return true;
        const n = g.slice();
        cells.forEach(([a,d])=>{ n[(r+a)*N+c+d] = 1; });
        clearFullLines(n);
        if(search(n, rest)) return true;
      }
    }
    return false;
  };
  return search(start, [...list].sort((x,y)=>y.length-x.length));
}
function clearFullLines(g){
  const hit = new Set();
  for(let i=0;i<N;i++){
    let row = true, col = true;
    for(let j=0;j<N;j++){ if(!g[i*N+j]) row = false; if(!g[j*N+i]) col = false; }
    for(let j=0;j<N;j++){ if(row) hit.add(i*N+j); if(col) hit.add(j*N+i); }
  }
  hit.forEach(k=>{ if(g[k] === 1) g[k] = 0; else if(g[k] === 3) g[k] = 1; });
}

function spawnIce(){
  const empty = [];
  for(let r=0;r<N;r++)for(let c=0;c<N;c++) if(board[r][c]===null) empty.push([r,c]);
  if(empty.length < 20) return;
  if(mode === 'daily') rng = dailyRng(refillCount*2 + 1);
  const [r,c] = empty[Math.floor(rng()*empty.length)];
  board[r][c] = {t:'b', color:'#7FB8D8', kind:'i', hp:2};
  if(!clearTimer) renderBoard(); // w trakcie animacji czyszczenia planszę odświeży animateClear
  sndIce();
}

let traySig = '', trayPending = false;
function traySignature(){
  return pieces.map(p => p.used ? 'u' : (p.cells.map(c=>c.join('.')).join('|') + p.color + p.goldIdx + (p.rotUnlocked?'R':'') + (affordableFits(p)?'F':'') + (fitsAnywhereCells(p.cells)?'f':''))).join('#') + rotTokens + lang;
}
function renderTray(force){
  if(dragging){ trayPending = true; return; }
  const sig = traySignature();
  if(!force && sig === traySig && trayEl.children.length === pieces.length) return;
  traySig = sig; trayPending = false;
  trayEl.innerHTML = '';
  pieces.forEach((p,idx)=>{
    const slot = document.createElement('div');
    slot.className = 'piece-slot';
    if(!p.used){
      const rows = Math.max(...p.cells.map(c=>c[0]))+1;
      const cols = Math.max(...p.cells.map(c=>c[1]))+1;
      const el = document.createElement('div');
      el.className = 'piece';
      el.style.gridTemplateColumns = `repeat(${cols},var(--pc))`;
      const map = {};
      p.cells.forEach((c,i)=>{ map[c[0]+','+c[1]] = i; });
      for(let r=0;r<rows;r++)for(let c=0;c<cols;c++){
        const d = document.createElement('div');
        const key = r+','+c;
        if(key in map){
          d.className = 'pcell' + (map[key] === p.goldIdx ? ' gold' : '');
          d.style.background = p.color;
        } else d.className = 'pcell empty';
        el.appendChild(d);
      }
      const wrap = document.createElement('div');
      wrap.className = 'piece-wrap';
      wrap.appendChild(el);
      slot.appendChild(wrap);
      const fits = affordableFits(p);
      if(!fits){
        el.classList.add('disabled');
        const nw = document.createElement('div');
        nw.className = 'nofit-wrap';
        const warn = document.createElement('div');
        warn.className = 'nofit'; warn.textContent = t('nofit');
        nw.appendChild(warn);
        slot.appendChild(nw);
      } else {
        // Chwyt na całym polu wokół klocka - samo pole 1x1 ma na telefonie 18 px.
        wrap.classList.add('grab');
        wrap.addEventListener('pointerdown', e => startDrag(e, idx));
        const rb = document.createElement('button');
        rb.className = 'rot-btn' + (p.rotUnlocked ? ' unlocked' : '');
        rb.innerHTML = '<span class="ri">&#8635;</span><span>' + t(p.rotUnlocked ? 'rotateFree' : 'rotate') + '</span>';
        rb.disabled = isSymmetric(p.cells) || (!p.rotUnlocked && rotTokens === 0);
        rb.title = p.rotUnlocked ? t('rotFreeTip') : t('rotUnlockTip');
        rb.addEventListener('click', ev => { ev.stopPropagation(); rotatePiece(idx); });
        rb.addEventListener('pointerdown', ev => ev.stopPropagation());
        slot.appendChild(rb);
      }
    }
    trayEl.appendChild(slot);
  });
}

// Kwadraty 1x1, 2x2 i 3x3 po obrocie są takie same - obrót tylko marnowałby żeton.
function isSymmetric(cells){
  const key = cs => cs.map(c=>c.join()).sort().join('|');
  return key(cells) === key(rotateCells(cells));
}

function rotatePiece(idx){
  const p = pieces[idx];
  if(dragging || isSymmetric(p.cells)) return;
  if(!p.rotUnlocked){
    if(rotTokens === 0) return;
    rotTokens--; p.rotUnlocked = true;
    updateTokens();
  }
  p.cells = rotateCells(p.cells);
  sndRotate();
  renderTray();
  saveGame();
}

function canPlace(cells, r0, c0){
  return cells.every(([r,c])=>{
    const rr=r0+r, cc=c0+c;
    return rr>=0 && rr<N && cc>=0 && cc<N && board[rr][cc]===null;
  });
}

function fitsAnywhereCells(cells){
  for(let r=0;r<N;r++)for(let c=0;c<N;c++) if(canPlace(cells,r,c)) return true;
  return false;
}

function affordableFits(p){
  if(fitsAnywhereCells(p.cells)) return true;
  if(p.rotUnlocked || rotTokens > 0){
    let cs = p.cells;
    for(let i=0;i<3;i++){
      cs = rotateCells(cs);
      if(fitsAnywhereCells(cs)) return true;
    }
  }
  return false;
}

// ================= Drag & drop =================
function startDrag(e, idx){
  if(gameOver) return;
  if(dragging){
    // Drugi palec nie przejmuje trwającego gestu. Nowy palec "główny" oznacza jednak, że
    // poprzedni już nie dotyka ekranu, a jego pointerup przepadł - wtedy zaczynamy od nowa.
    if(!e.isPrimary) return;
    cancelDrag();
  }
  const isBomb = (idx === 'bomb');
  const p = isBomb ? null : pieces[idx];
  if(!isBomb && !fitsAnywhereCells(p.cells)){ sndBad(); return; }
  e.preventDefault();
  sndPick();

  const boardRect = boardEl.getBoundingClientRect();
  const cellSize = (boardRect.width - 16 - 4*(N-1)) / N;
  const cells = isBomb ? [[0,0]] : p.cells;
  const rows = Math.max(...cells.map(c=>c[0]))+1;
  const cols = Math.max(...cells.map(c=>c[1]))+1;

  ghostEl.innerHTML = '';
  ghostEl.style.display = 'grid';
  ghostEl.style.gridTemplateColumns = `repeat(${cols},${cellSize}px)`;
  const map = {};
  cells.forEach((c,i)=>{ map[c[0]+','+c[1]] = i; });
  for(let r=0;r<rows;r++)for(let c=0;c<cols;c++){
    const d = document.createElement('div');
    const key = r+','+c;
    d.style.width = d.style.height = cellSize+'px';
    if(key in map){
      d.className = 'gcell' + (!isBomb && map[key] === p.goldIdx ? ' gold' : '');
      if(isBomb){ d.style.background = 'var(--c1)'; d.style.fontSize = cellSize*0.6+'px'; d.textContent = '\u{1F4A3}'; }
      else d.style.background = p.color;
    } else d.className = 'gcell empty';
    ghostEl.appendChild(d);
  }

  const touchLift = e.pointerType === 'touch' ? 70 : 0;
  dragging = {idx, p, isBomb, cellSize, touchLift, pointerId: e.pointerId, target: e.currentTarget,
              gw: cols*cellSize + (cols-1)*4, gh: rows*cellSize + (rows-1)*4};
  document.body.classList.add('dragging');
  try{ e.currentTarget.setPointerCapture(e.pointerId); }catch(err){}
  moveDrag(e);
  window.addEventListener('pointermove', moveDrag, {passive:false});
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', abortDrag);
}

function ghostOrigin(e){
  return {x: e.clientX - dragging.gw/2, y: e.clientY - dragging.gh/2 - dragging.touchLift};
}

function moveDrag(e){
  if(!dragging || e.pointerId !== dragging.pointerId) return;
  e.preventDefault();
  const {x,y} = ghostOrigin(e);
  ghostEl.style.transform = `translate(${x}px,${y}px)`;
  clearPreview();
  const tc = targetCell(x,y);
  if(!tc) return;
  if(dragging.isBomb) showBombPreview(tc.r, tc.c);
  else if(canPlace(dragging.p.cells, tc.r, tc.c)) showPreview(tc.r, tc.c);
}

function targetCell(gx, gy){
  const br = boardEl.getBoundingClientRect();
  const cs = dragging.cellSize + 4;
  const c = Math.round((gx - br.left - 8) / cs);
  const r = Math.round((gy - br.top - 8) / cs);
  if(r < -1 || r > N || c < -1 || c > N) return null;
  return {r: Math.max(0, Math.min(N-1, r)), c: Math.max(0, Math.min(N-1, c))};
}

function clearPreview(){
  boardEl.querySelectorAll('.preview-ok,.will-clear,.bomb-preview').forEach(el=>{
    el.classList.remove('preview-ok','will-clear','will-mono','bomb-preview');
    if(!el.classList.contains('filled')) el.style.background = '';
  });
}

function showPreview(r0,c0){
  const p = dragging.p;
  const temp = board.map(row=>row.slice());
  p.cells.forEach(([r,c])=>{ temp[r0+r][c0+c] = {t:'b', color:p.color, kind:'n'}; });
  p.cells.forEach(([r,c])=>{
    const el = cellAt(r0+r, c0+c);
    el.classList.add('preview-ok');
    el.style.background = p.color;
  });
  const lines = findFullLines(temp);
  lines.rows.forEach(r=>{ const m = isMonoRow(r,temp); for(let c=0;c<N;c++) cellAt(r,c).classList.add('will-clear', ...(m ? ['will-mono'] : [])); });
  lines.cols.forEach(c=>{ const m = isMonoCol(c,temp); for(let r=0;r<N;r++) cellAt(r,c).classList.add('will-clear', ...(m ? ['will-mono'] : [])); });
}

function showBombPreview(r0,c0){
  for(let r=r0-1;r<=r0+1;r++)for(let c=c0-1;c<=c0+1;c++){
    if(r>=0 && r<N && c>=0 && c<N) cellAt(r,c).classList.add('bomb-preview');
  }
}

// Sprzątanie po geście, bez decyzji co dalej z klockiem.
function releaseDrag(){
  window.removeEventListener('pointermove', moveDrag);
  window.removeEventListener('pointerup', endDrag);
  window.removeEventListener('pointercancel', abortDrag);
  const d = dragging;
  dragging = null;
  document.body.classList.remove('dragging');
  try{ d.target.releasePointerCapture(d.pointerId); }catch(err){}
  ghostEl.style.display = 'none';
  clearPreview();
  if(trayPending) renderTray(true);
  return d;
}

// Klocek wraca na tackę: gest przerwał system (połączenie, powiadomienie, gest iOS).
function cancelDrag(){ if(dragging) releaseDrag(); }
function abortDrag(e){ if(dragging && e.pointerId === dragging.pointerId) cancelDrag(); }

function endDrag(e){
  if(!dragging || e.pointerId !== dragging.pointerId) return;
  const {x,y} = ghostOrigin(e);
  const tc = targetCell(x,y);
  const d = releaseDrag();
  if(!tc){ sndBad(); return; }
  if(d.isBomb){ detonate(tc.r, tc.c, e); return; }
  if(canPlace(d.p.cells, tc.r, tc.c)) placePiece(d.idx, tc.r, tc.c, e);
  else { sndBad(); renderTray(); }
}

// ================= Bomba =================
bombSlot.addEventListener('pointerdown', e => { if(bombReady && !gameOver) startDrag(e, 'bomb'); });

// Pasek ładuje się też przy gotowej bombie - pełny czeka i zamienia się w kolejną po jej użyciu.
function chargeBar(n){
  monoCharge = Math.min(BAR_MAX, monoCharge + n);
  if(!bombReady && monoCharge >= BAR_MAX){ monoCharge = 0; bombReady = true; }
  updateBar();
}

function detonate(r0, c0, e){
  let hits = 0;
  for(let r=r0-1;r<=r0+1;r++)for(let c=c0-1;c<=c0+1;c++) if(board[r] && board[r][c] && board[r][c].t === 'b') hits++;
  if(!hits){ sndBad(); return; } // nic do zniszczenia - bomba zostaje w slocie
  bombReady = false;
  chargeBar(0);
  let destroyed = 0;
  for(let r=r0-1;r<=r0+1;r++)for(let c=c0-1;c<=c0+1;c++){
    if(r<0||r>=N||c<0||c>=N) continue;
    const v = board[r][c];
    if(v && v.t === 'b'){ board[r][c] = null; destroyed++; cellAt(r,c).classList.add('clearing'); }
  }
  sndBomb();
  updateScore(destroyed * BOMB_PER_CELL);
  saveGame();
  showFloatText(e, t('boom') + ' +' + (destroyed*BOMB_PER_CELL), '');
  setTimeout(()=>{ renderBoard(); renderTray(); checkGameOver(); }, 320);
}

// ================= Logika =================
function placePiece(idx, r0, c0, e){
  const p = pieces[idx];
  let starHits = 0;
  p.cells.forEach(([r,c],i)=>{
    const rr = r0+r, cc = c0+c;
    board[rr][cc] = {t:'b', color:p.color, kind: (i===p.goldIdx ? 'g' : 'n')};
    if(stars.has(rr+','+cc)){ stars.delete(rr+','+cc); starHits++; }
    const el = cellAt(rr, cc);
    el.classList.remove('star');
    el.classList.add('filled','pop');
    if(i===p.goldIdx) el.classList.add('gold');
    el.style.background = p.color;
  });
  p.used = true;
  updateScore(p.cells.length);
  sndPlace();
  if(starHits > 0){
    updateScore(starHits * STAR_BONUS);
    sndStar();
    showFloatText(e, '\u2605 +' + starHits*STAR_BONUS, 'gold-t', -30);
  }

  const lines = findFullLines(board);
  const nLines = lines.rows.length + lines.cols.length;
  if(nLines > 0){
    streak++;
    stats.lines += nLines;
    stats.maxStreak = Math.max(stats.maxStreak, streak);
    let monoLines = 0, goldCleared = 0;
    const lineCells = collectLineCells(lines);
    lines.rows.forEach(r=>{ if(isMonoRow(r)) monoLines++; });
    lines.cols.forEach(c=>{ if(isMonoCol(c)) monoLines++; });
    lineCells.forEach(key=>{
      const [r,c] = key.split(',').map(Number);
      const v = board[r][c];
      if(v && v.t==='b' && v.kind==='g') goldCleared++;
    });

    const lineBonus = nLines*9 + (nLines-1)*9 + (streak-1)*5;
    const monoBonus = monoLines * MONO_BONUS;
    const goldBonus = goldCleared * GOLD_BONUS;
    updateScore(lineBonus + monoBonus + goldBonus);
    sndClear(nLines, monoLines > 0);
    if(goldCleared > 0) sndGold();
    showFloat(e, nLines, lineBonus, monoLines, monoBonus, goldCleared, goldBonus);

    if(monoLines > 0) chargeBar(monoLines);
    if(nLines >= 4 && rotTokens < MAX_TOKENS){
      rotTokens++;
      updateTokens(true);
      sndToken();
      showFloatText(e, t('rotGain'), 'rot', -70);
    }
    animateClear(lines);
  } else {
    streak = 0;
  }

  updateRunInfo();
  if(pieces.every(x=>x.used) && !dailyDone()) refillTray();
  else renderTray();
  saveGame();

  setTimeout(checkGameOver, nLines > 0 ? 350 : 50);
}

// Linia koloru: co najmniej MONO_MIN pól tego samego koloru. Kamienie i lód się nie liczą.
function isMonoLine(cells){
  const count = {};
  return cells.some(v => v && v.t === 'b' && v.kind !== 'i' && (count[v.color] = (count[v.color]||0) + 1) >= MONO_MIN);
}
function isMonoRow(r, b = board){ return isMonoLine(b[r]); }
function isMonoCol(c, b = board){ return isMonoLine(b.map(row => row[c])); }

function findFullLines(b){
  const rows=[], cols=[];
  for(let r=0;r<N;r++) if(b[r].every(v=>v!==null)) rows.push(r);
  for(let c=0;c<N;c++){
    let full=true;
    for(let r=0;r<N;r++) if(b[r][c]===null){full=false;break}
    if(full) cols.push(c);
  }
  return {rows, cols};
}

function collectLineCells(lines){
  const s = new Set();
  lines.rows.forEach(r=>{for(let c=0;c<N;c++)s.add(r+','+c)});
  lines.cols.forEach(c=>{for(let r=0;r<N;r++)s.add(r+','+c)});
  return s;
}

// Stan planszy zmienia się od razu, animacja jest tylko wizualna. Dzięki temu nowa
// tacka, przelosowanie "uczciwego rozdania" i koniec gry liczą się na planszy PO
// wyczyszczeniu linii (wcześniej przez 300 ms wszystkie klocki świeciły "nie pasuje").
let clearTimer = null;
function animateClear(lines){
  const toClear = collectLineCells(lines);
  let anyIce = false;
  toClear.forEach(key=>{
    const [r,c] = key.split(',').map(Number);
    const v = board[r][c];
    if(!v || v.t === 'stone') return;
    if(v.kind === 'i' && v.hp > 1){ v.hp--; anyIce = true; return; }
    board[r][c] = null;
    cellAt(r,c).classList.add('clearing');
  });
  if(anyIce) sndIce();
  clearTimeout(clearTimer);
  clearTimer = setTimeout(()=>{ clearTimer = null; renderBoard(); }, 300);
}

function showFloat(e, nLines, lineBonus, monoLines, monoBonus, goldCleared, goldBonus){
  const msgs = t('floats');
  showFloatText(e, msgs[Math.min(nLines,4)-1] + ' +' + lineBonus, '');
  if(streak >= 2) showFloatText(e, t('streak') + ' x' + streak, 'streak', 32);
  if(monoLines > 0) showFloatText(e, t('mono') + ' +' + monoBonus, 'mono', -36);
  if(goldCleared > 0) showFloatText(e, t('gold') + ' +' + goldBonus, 'gold-t', -104);
}

function showFloatText(e, text, cls, dy){
  const el = document.createElement('div');
  el.className = 'float-text' + (cls ? ' ' + cls : '');
  el.textContent = text;
  el.style.left = Math.min(e.clientX, window.innerWidth-190) + 'px';
  el.style.top = (e.clientY - 60 + (dy||0)) + 'px';
  document.body.appendChild(el);
  setTimeout(()=>el.remove(), 1000);
}

function checkGameOver(){
  if(gameOver) return;
  if(dailyDone()){ endGame(true); return; }
  const alive = pieces.filter(p=>!p.used);
  if(alive.length && alive.every(p=>!affordableFits(p)) && !bombReady) endGame(false);
  else renderTray();
}

let overTimer = 0;
// done = wyzwanie dnia dograne do ostatniej tacki
function endGame(done){
  if(gameOver) return;
  gameOver = true;
  clearSave();
  boardEl.classList.add('dim');
  if(done) sndWin(); else sndGameOver();
  const r = runResult(done);
  if(mode === 'daily' && !practice) recordDaily(r);
  if(!practice) submitScore(mode, score);
  overTimer = setTimeout(()=>showResult(r), 700);
}
// Punkt zaczepienia dla appki iOS: bridge.js opakowuje tę funkcję i wysyła wynik do Game Center.
function submitScore(m, points){}

function runResult(done){
  return {seed:dailySeed, score, trays:refillCount, done:!!done, level:level(), lines:stats.lines,
          maxStreak:stats.maxStreak, tokens:rotTokens, record:isNewRecord()};
}
function setText(id, key){ const el = document.getElementById(id); el.dataset.i18n = key; el.innerHTML = t(key); }
function showResult(r){
  const daily = mode === 'daily';
  setText('over-title', r.done ? 'dailyDone' : 'gameOver');
  setText('over-why', r.done ? 'dailyDoneWhy' : 'gameOverWhy');
  setText('restart', daily && playedToday() ? 'practiceBtn' : 'again');
  document.getElementById('final-score').textContent = r.score;
  fillSummary(r);
  document.getElementById('new-record').style.display = r.record ? 'block' : 'none';
  const note = document.getElementById('daily-note');
  // Partia dokończona po północy: dzisiejsze wyzwanie już czeka, więc bez "jutro".
  note.style.display = daily && (practice || playedToday()) ? 'block' : 'none';
  note.textContent = practice ? t('practiceNote')(dailyLog.result.score) : t('dailyNote');
  document.getElementById('share').style.display = daily && !practice ? 'inline-block' : 'none';
  overlay.classList.add('show');
}

function fillSummary(r = runResult()){
  const box = document.getElementById('summary');
  box.innerHTML = '';
  (mode === 'daily'
    ? [['tray', r.trays + '/' + DAILY_TRAYS], ['sumLines', r.lines], ['sumStreak', r.maxStreak], ['days', dayStreak()]]
    : [['level', r.level], ['sumLines', r.lines], ['sumStreak', r.maxStreak], ['sumTokens', r.tokens]]).forEach(([key, val])=>{
    const d = document.createElement('div');
    const v = document.createElement('div'); v.className = 'sv'; v.textContent = val;
    const l = document.createElement('div'); l.className = 'sl'; l.textContent = t(key);
    d.append(v, l); box.appendChild(d);
  });
}

// ================= Zapis partii =================
// iOS regularnie ubija WKWebView w tle, a odświeżenie strony kasowało partię.
// Zapis po każdym ruchu i przy chowaniu strony; w menu pojawia się "Kontynuuj grę".
const SAVE_VER = 2; // 2: v0.7.0, nowe zasady i statystyki partii
// Dwa zapisy: wyzwanie dnia osobno, bo ma jedną próbę i inny tryb nie może jej skasować.
const SLOTS = {save:['simple','advanced'], saveDaily:['daily']};
let saveSeq = Math.max(0, ...Object.keys(SLOTS).map(k => (store.get(k, null) || {}).at || 0)); // który zapis był grany ostatnio
function slotOf(m){ return m === 'daily' ? 'saveDaily' : 'save'; }
function saveGame(){
  if(!mode || !board || gameOver) return;
  store.set(slotOf(mode), {v:SAVE_VER, at:++saveSeq, mode, practice, dailySeed, layout:currentLayoutIdx, board, stars:[...stars], score, streak,
                     pieces, rotTokens, monoCharge, bombReady, refillCount, startBest, stats});
}
function clearSave(){ store.set(slotOf(mode), null); }
function readSlot(key){
  const s = store.get(key, null);
  return s && s.v === SAVE_VER && SLOTS[key].includes(s.mode) ? s : null;
}
function resumeSlot(key){
  const s = readSlot(key);
  if(!s || !restoreGame(s)) return false;
  continueGame();
  return true;
}
// Wczytuje partię graną ostatnio, a gdy jest uszkodzona - drugą.
function loadSave(){
  settleDaily();
  return Object.keys(SLOTS).map(readSlot).filter(Boolean).sort((a,b)=>(b.at||0)-(a.at||0)).some(restoreGame);
}
function restoreGame(s){
  try{
    if(!Array.isArray(s.board) || s.board.length !== N || !Array.isArray(s.pieces) || s.pieces.length !== 3) throw new Error('save');
    mode = s.mode; practice = !!s.practice; dailySeed = s.dailySeed; currentLayoutIdx = s.layout;
    board = s.board; stars = new Set(s.stars); score = s.score; streak = s.streak; pieces = s.pieces;
    rotTokens = s.rotTokens; monoCharge = s.monoCharge; bombReady = s.bombReady; refillCount = s.refillCount;
    startBest = s.startBest; stats = Object.assign(newStats(), s.stats);
    gameOver = false; rng = Math.random; // tryb dzienny i tak losuje z ziarna per tacka
    drawScore();
    boardEl.classList.remove('dim');
    setLayoutLabel(); updateRunInfo(); updateTokens(); updateBar(); renderBoard();
    traySig = ''; renderTray(true);
    return true;
  }catch(e){ store.set(slotOf(s.mode), null); mode = null; board = undefined; pieces = []; return false; }
}
document.addEventListener('visibilitychange', ()=>{
  if(document.visibilityState === 'hidden') saveGame();
  else { settleDaily(); updateDailyCard(); } // menu otwarte od wczoraj
});
window.addEventListener('pagehide', saveGame);

// ================= Instalacja (PWA) =================
const isStandalone = (window.matchMedia ? window.matchMedia('(display-mode: standalone)').matches : false) || navigator.standalone === true;
if(isStandalone) document.body.classList.add('standalone');
const UA = navigator.userAgent || '';
const isIOS = /iPhone|iPad|iPod/.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isAndroid = /Android/.test(UA);
const isIOSSafari = isIOS && /Safari/.test(UA) && !/CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo/.test(UA);
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; });
window.addEventListener('appinstalled', () => { deferredInstall = null; document.body.classList.add('standalone'); document.getElementById('install').classList.remove('show'); });

function renderInstall(){
  const steps = t('instSteps'), intro = t('instIntro');
  const nativeBtn = document.getElementById('inst-native');
  const introEl = document.getElementById('inst-intro');
  const list = document.getElementById('inst-steps');
  let key, introTxt;
  if(isStandalone){ list.innerHTML = ''; introEl.textContent = t('installedNote'); nativeBtn.style.display = 'none'; return; }
  if(isIOS){ key = 'ios'; introTxt = intro.ios + (isIOSSafari ? '' : ' ' + t('instNotSafari')); }
  else if(isAndroid){ key = deferredInstall ? 'androidNative' : 'android'; introTxt = intro.android; }
  else { key = deferredInstall ? 'desktopNative' : 'desktop'; introTxt = intro.desktop; }
  introEl.textContent = introTxt;
  list.innerHTML = steps[key].map(s => '<li>' + s + '</li>').join('');
  nativeBtn.style.display = deferredInstall ? 'inline-block' : 'none';
}
document.getElementById('install-btn').addEventListener('click', ()=>{ sndUi(); renderInstall(); document.getElementById('install').classList.add('show'); });
document.getElementById('inst-close').addEventListener('click', ()=>{ sndUi(); document.getElementById('install').classList.remove('show'); });
document.getElementById('inst-native').addEventListener('click', async ()=>{
  sndUi();
  if(!deferredInstall) return;
  deferredInstall.prompt();
  try{ await deferredInstall.userChoice; }catch(e){}
  deferredInstall = null;
  renderInstall();
});

// ================= Share / restart =================
// Na telefonie systemowe okno udostępniania, na komputerze schowek. Appka iOS woła
// shareMessage() z bridge.js i pokazuje własne okno.
// Zawsze wynik punktowanej próby, nie treningu ani innej partii.
function shareMessage(){
  const r = dailyLog.result, days = dayStreak();
  return t('shareText')(dailyDateStr(r.seed), r.score, r.trays + '/' + DAILY_TRAYS)
    + (days > 0 ? '\n' + t('days') + ': ' + days : '') + '\nhttps://blokado.fun';
}
const nativeShare = !!navigator.share && !!window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
if(nativeShare) document.getElementById('share').dataset.i18n = 'shareResult';
document.getElementById('share').addEventListener('click', function(){
  sndUi();
  const txt = shareMessage();
  const btn = this;
  if(nativeShare){ navigator.share({text: txt}).catch(()=>{}); return; }
  function done(){ btn.textContent = t('copied'); setTimeout(()=>btn.textContent = t(btn.dataset.i18n), 1500); }
  function fallback(){
    const ta = document.createElement('textarea');
    ta.value = txt; document.body.appendChild(ta);
    ta.select(); try{ document.execCommand('copy'); done(); }catch(err){}
    ta.remove();
  }
  if(navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(txt).then(done).catch(fallback);
  } else fallback();
});

document.getElementById('restart').addEventListener('click', ()=>{
  sndUi();
  overlay.classList.remove('show'); menuEl.classList.remove('show');
  practice = mode === 'daily' && playedToday();
  if(practice && resumeSlot('saveDaily')) return; // zaczęty wcześniej trening
  newGame();
});

// ================= Start =================
document.getElementById('version').textContent = 'v' + APP_VERSION;
applyLang();
loadSave();
showMenu();
