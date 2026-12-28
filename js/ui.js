/* 火星议会 · 界面与对局调度 */
(function (root) {
  const NS = root.MarsCouncil;
  const D = NS.data, G = NS.game, AI = NS.ai, DLG = NS.dialogue;
  const { TRACKS, PARTIES, CARDS, CARD_ORDER, PROPOSALS, MOODS, EVENTS, RULES, PERSONAS, DIFFICULTY, EMOTIONS, SECRETS, secretHit, secretText } = D;
  const $ = id => document.getElementById(id);
  const SEATS = [0, 1, 2, 3, 4], sg = G.sign, ST = G.STANCE;
  const MOOD_BRIEF = { '亢奋': '讨好+1', '愤怒': '段子+2', '焦虑': '数据+2', '疲惫': '无加成' };
  const SVG = document.createElement('div').namespaceURI.replace('1999/xhtml', '2000/svg'); // 命名空间，不是网络地址
  const SPEEDS = [['0.5', '0.5×'], ['1', '1×'], ['2', '2×'], ['4', '4×'], ['0', '极速']];

  /* ---------- 小工具 ---------- */
  function el(tag, cls, kids, attrs) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (kids !== undefined && kids !== null) (Array.isArray(kids) ? kids : [kids]).forEach(k => { if (k !== null && k !== undefined && k !== false) n.append(k); });
    if (attrs) for (const k in attrs) {
      if (k === 'on') n.addEventListener(tag === 'select' || tag === 'input' ? 'change' : 'click', attrs[k]);
      else if (k in n && k !== 'list') n[k] = attrs[k]; else n.setAttribute(k, attrs[k]);
    }
    return n;
  }
  const btn = (text, on, cls, attrs) => el('button', 'btn ' + (cls || ''), text, Object.assign({ type: 'button', on }, attrs));
  const avatar = i => el('span', 'av s' + i, i < 0 ? '议' : PARTIES[i].mark, { 'aria-hidden': 'true' });
  const put = (node, kids) => { node.replaceChildren(); kids.forEach(k => k && node.append(k)); };
  function load(key, def) { try { return Object.assign({}, def, JSON.parse(localStorage.getItem('mars-council-' + key))); } catch (e) { return Object.assign({}, def); } }
  function save(key, v) { try { localStorage.setItem('mars-council-' + key, JSON.stringify(v)); } catch (e) { /* 静默 */ } }

  const cfg = load('settings', { seat: -1, difficulty: 'normal', speed: '1', autoplay: false, events: true, secrets: true, pledges: true });
  if (!DIFFICULTY[cfg.difficulty]) cfg.difficulty = 'normal';
  if (!SPEEDS.some(s => s[0] === cfg.speed)) cfg.speed = '1';
  if (![-1, 0, 1, 2, 3, 4].includes(cfg.seat)) cfg.seat = -1;
  const stats = load('stats', { games: 0, wins: [0, 0, 0, 0, 0], kkGames: 0, kkWins: 0, bets: 0, betHits: 0, streak: 0, bestStreak: 0 });
  const SAVE_VERSION = 4; // 规则或 AI 改动后要加一，旧存档重放会对不上
  if (!Array.isArray(stats.wins) || stats.wins.length !== 5) stats.wins = [0, 0, 0, 0, 0];

  let cur = null;      // 当前对局
  let gameNo = 0;      // 对局编号，用来丢弃过期回调
  let timer = null;    // 唯一的活动定时器
  let stick = true;    // 记录是否跟随最新

  let lastTop = 0;

  function clearTimer() { if (timer !== null) { clearTimeout(timer); timer = null; } }
  function schedule(fn, ms) {
    clearTimer();
    const id = gameNo;
    timer = setTimeout(() => { timer = null; if (id === gameNo) fn(); }, ms);
  }
  const newSeed = () => Math.random().toString(36).slice(2, 8);
  const mySeat = () => (cur ? cur.table.state.seats.findIndex(s => s.human) : -1);
  const nameOf = i => (i < 0 ? '议长' : cur.table.state.seats[i].name);

  /* ---------- 对局生命周期 ---------- */
  // opt: { difficulty, events, god }，省略则用当前设置
  function openTable(seed, seat, opt) {
    clearTimer(); gameNo++; closeDlg();
    const o = Object.assign({ difficulty: cfg.difficulty, events: cfg.events, secrets: cfg.secrets, pledges: cfg.pledges, god: false }, opt), god = o.god && seat < 0;
    const seats = SEATS.map(i => (i === seat ? { name: 'kk', human: true } : {}));
    cur = {
      table: AI.createTable({ seed: seed || newSeed(), seats, difficulty: o.difficulty, events: o.events, secrets: o.secrets, pledges: o.pledges }), seat0: seat, events: o.events, secrets: o.secrets, pledges: o.pledges, rush: false,
      cursor: 0, paused: false, god, sawGod: god, waiting: -1, done: false, form: null, bet: null, lastBet: null, peekRound: 0, advice: null,
      vis: { round: 0, mood: '', event: null, nextEvent: null, proposal: 0, next: null, chair: -1, tracks: [0, 0, 0, 0, 0], prestige: SEATS.map(() => RULES.startPrestige), played: SEATS.map(() => []), pledged: [0, 0, 0, 0, 0], was: null, speeches: SEATS.map(() => null), locked: SEATS.map(() => false), plays: null, stance: null, hist: 0, tally: null, turn: -1 }
    };
    $('setup').hidden = true; $('game').hidden = false;
    $('stream').replaceChildren(); $('council').replaceChildren(); $('panel').dataset.k = ''; stick = true; $('latest').hidden = true;
  }
  function startGame(seed, seat, opt) { openTable(seed, seat, opt); renderAll(); tick(); }

  /* 存档：种子 + 操作流水。刷新或误关页面后重放一遍即可续局 */
  function saveGame() {
    if (!cur || cur.done) return;
    const t = cur.table;
    save('save', { v: SAVE_VERSION, seed: t.seed, difficulty: t.difficulty, events: cur.events, secrets: cur.secrets, pledges: cur.pledges, bet: cur.bet, peek: cur.peekRound, seat0: cur.seat0, ops: t.ops, cursor: cur.cursor, log: t.state.log.length, round: cur.vis.round, seat: mySeat(), sawGod: cur.sawGod });
  }
  function dropSave() { try { localStorage.removeItem('mars-council-save'); } catch (e) { /* 静默 */ } }
  function savedGame() { const s = load('save', {}); return s.v === SAVE_VERSION && Array.isArray(s.ops) && DIFFICULTY[s.difficulty] ? s : null; }
  function resumeSaved() {
    const s = savedGame(); if (!s) return;
    let good = false;
    try {
      openTable(s.seed, s.seat0, { difficulty: s.difficulty, events: s.events, secrets: s.secrets, pledges: s.pledges });
      cur.table.replay(s.ops);
      good = cur.table.state.log.length === s.log;
    } catch (e) { good = false; }
    if (!good) { dropSave(); toSetup(); openDlg('接不上了', [el('p', '', '这份存档和当前版本对不上，已经清除。请开新局。')]); return; }
    cur.sawGod = !!s.sawGod; cur.peekRound = s.peek || 0; cur.cursor = s.cursor;
    cur.table.state.log.slice(0, s.cursor).forEach(e => applyEntry(cur.vis, e));
    cur.lastBet = null; cur.bet = s.bet && s.bet.round === cur.vis.round && canBet() ? s.bet : null; rebuildStream(); renderAll(); tick();
  }
  function toSetup() { clearTimer(); gameNo++; closeDlg(); cur = null; $('game').hidden = true; renderSetup(); $('setup').hidden = false; window.scrollTo(0, 0); }

  function visible(e) {
    // 接管时 AI 已锁的牌，亮牌前不给看，否则换座就能偷看别人的牌
    if (e.data.type === 'lockdetail' && !e.data.byHuman && !cur.god && cur.table.state.history.length < e.round) return false;
    return e.visibleTo === 'all' || cur.god || e.visibleTo.includes(mySeat());
  }

  function delayOf(e) {
    const t = e.data.type;
    if (cfg.speed === '0' || cur.rush) return 0;
    let ms = 1500;
    if (e.kind === 'say') ms = Math.min(3500, 900 + 45 * e.text.length);
    else if (t === 'locked' || t === 'lockdetail') ms = cur.god ? 900 : 280;
    else if (t === 'agenda' || t === 'reveal' || t === 'tally' || t === 'payout' || t === 'secrets') ms = 3200;
    else if (t === 'lockstart') ms = 700;
    return ms / Number(cfg.speed);
  }

  /* 推进一条可见事件；非暂停时安排下一条 */
  function tick() {
    clearTimer();
    if (!cur || cur.done) return;
    for (;;) {
      const log = cur.table.state.log;
      if (cur.cursor < log.length) {
        const e = log[cur.cursor++];
        applyEntry(cur.vis, e);
        if (!visible(e)) continue;
        if (cur.rush && (e.data.type === 'reveal' || (e.data.type === 'agenda' && e.round > 1 && mySeat() < 0))) cur.rush = false;
        appendEntry(e);
        renderBoard(); saveGame();
        if (e.data.type === 'over') { finish(); return; }
        if (!cur.paused) schedule(tick, delayOf(e));
        return;
      }
      const r = cur.table.next();
      if (r === 'human') { cur.rush = false; cur.waiting = cur.table.waitingSeat(); cur.form = null; cur.advice = null; cur.vis.turn = cur.waiting; renderAll(); saveGame(); return; }
      if (r === 'over') { finish(); return; }
    }
  }
  // 快进：入座时跳到轮到自己或亮牌，旁听时跳到亮牌或下一回合
  function rush() { if (!cur || cur.done || cur.waiting >= 0) return; cur.rush = true; cur.paused = false; stick = true; tick(); if (cur) renderControls(); }
  function resume() { if (cur && !cur.done && cur.waiting < 0 && !cur.paused) schedule(tick, 0); }

  function humanAct(fn) { // kk 提交一步
    try { fn(); } catch (err) { openDlg('这步不行', [el('p', '', err.message)]); return; }
    cur.waiting = -1; cur.form = null; stick = true;
    renderAll(); tick();
  }

  function finish() {
    if (cur.done) return;
    cur.done = true;
    const r = cur.table.state.result, me = mySeat();
    stats.games++; r.winners.forEach(i => { stats.wins[i]++; });
    if (me >= 0) { stats.kkGames++; if (r.winners.includes(me)) stats.kkWins++; }
    save('stats', stats); dropSave();
    renderAll(); showResult();
  }

  /* ---------- 已播出的局面（只由已经显示的事件推进） ---------- */
  function applyEntry(v, e) {
    const d = e.data;
    switch (d.type) {
      case 'agenda':
        Object.assign(v, { round: d.round, mood: d.mood, event: d.event, nextEvent: d.nextEvent, proposal: d.proposal, next: d.next, chair: d.chair, was: null, plays: null, stance: null, speeches: SEATS.map(() => null), locked: SEATS.map(() => false), turn: d.chair }); break;
      case 'speak': v.speeches[e.seat] = d; v.turn = (e.seat + 1) % 5 === v.chair ? -1 : (e.seat + 1) % 5; break;
      case 'locked': v.locked[e.seat] = true; v.turn = -1; break;
      case 'reveal': v.plays = d.plays; v.was = AI.totals(v.prestige, v.tracks); d.plays.forEach((x, i) => { if (x.pledge) v.pledged[i] = e.round; }); break;
      case 'tally': v.tally = d; v.tallyRound = e.round; v.stance = d.stance; v.tracks = d.tracks; settleBet(e.round, d.outcome); break;
      case 'payout': v.prestige = d.prestige; v.played = d.played; v.hist = e.round; break;
    }
  }

  /* ---------- 旁听席竞猜：亮牌前押结果，只记战绩，不影响对局 ---------- */
  const BETS = [['for', '通过'], ['against', '否决'], ['none', '搁置']];
  function canBet() { const v = cur.vis; return mySeat() < 0 && !cur.done && v.round > 0 && !v.plays && cur.peekRound !== v.round && !cur.god; }
  function placeBet(k) { if (!canBet()) return; cur.bet = { round: cur.vis.round, pick: k }; saveGame(); renderPanel(); }
  function settleBet(round, outcome) {
    const b = cur.bet; cur.bet = null;
    if (!b || b.round !== round) { cur.lastBet = null; return; }
    const hit = b.pick === (outcome || 'none');
    stats.bets++; if (hit) { stats.betHits++; stats.streak++; stats.bestStreak = Math.max(stats.bestStreak, stats.streak); } else stats.streak = 0;
    cur.lastBet = { round, hit }; save('stats', stats);
  }
  // 按发言计的票数，仅供参考
  function mouthCount(v) {
    const n = { for: 0, against: 0, undecided: 0 }; v.speeches.forEach(s => { if (s) n[s.stance]++; });
    return `嘴上：支持 ${n.for}，反对 ${n.against}，未定 ${n.undecided}`;
  }

  /* ---------- 密令 ---------- */
  const mySecret = () => { const me = mySeat(), a = cur.table.state.secrets; return me >= 0 && a ? a[me] : null; };
  function secretLine(x, tracks) { return `${secretText(x)}，得 ${RULES.secretPoints} 分（现 ${sg(tracks[x.track])}${secretHit(x, tracks) ? '，已满足' : ''}）`; }
  function oddsNow() { const v = cur.vis; return AI.winOdds(v.prestige, v.tracks, RULES.rounds - v.hist, cur.secrets ? historyShown() : null); }

  /* ---------- 渲染：版面 ---------- */
  function renderAll() { renderBoard(); renderPanel(); renderControls(); }
  function renderBoard() {
    const v = cur.vis, me = mySeat();
    $('game').classList.toggle('acting', cur.waiting >= 0);
    put($('top'), [
      el('b', '', '火星议会'), el('span', 'num', `第 ${v.round}/${RULES.rounds} 回合`),
      el('div', 'mood', [el('b', '', `舆情 ${v.mood}`), el('span', 'full', ' ' + (MOODS[v.mood] || '')), el('span', 'brief', ' ' + (MOOD_BRIEF[v.mood] || ''))])
    ]);
    $('game').classList.toggle('event', !!v.event);
    put($('tracks'), TRACKS.map((t, k) => el('div', 'track', [
      el('div', 'name', [t, el('b', 'num', sg(v.tracks[k]))]),
      el('div', 'pips', [-3, -2, -1, 0, 1, 2, 3].map(n => el('i', n === 0 ? 'zero' : n > 0 && n <= v.tracks[k] ? 'pos' : n < 0 && n >= v.tracks[k] ? 'neg' : '')), { 'aria-hidden': 'true' }),
      el('div', 'who', PARTIES.map((p, i) => ({ p, i })).filter(x => x.p.coef[k]).sort((a, b) => b.p.coef[k] - a.p.coef[k]).map(x =>
        el('span', '', [el('span', 'brief', x.p.mark), el('span', 'full', nameOf(x.i)), el('b', 'num', (x.p.coef[k] < 0 ? '−' : '×') + Math.abs(x.p.coef[k]))])))
    ])));
    const p = PROPOSALS[v.proposal - 1], n = v.next ? PROPOSALS[v.next - 1] : null;
    put($('prop'), p ? [
      el('h2', '', p.title),
      el('div', 'eff', [
        el('span', 'f', shiftText('支持胜', p, 'for', v.event)), el('span', 'a', shiftText('反对胜', p, 'against', v.event))
      ]),
      v.event ? el('div', 'evt', [el('b', '', '突发 ' + EVENTS[v.event].name), el('span', '', EVENTS[v.event].desc)]) : null,
      me >= 0 && v.tallyRound !== v.round ? el('div', 'small dim', leanText(me, p)) : null, // 结算后国策已变，再算就错了
      mySecret() ? el('div', 'small secret', [el('b', '', '你的密令　'), secretLine(mySecret(), v.tracks)]) : null,
      el('div', 'next', n ? `下一项：${n.title}（${TRACKS[n.x]}／${TRACKS[n.y]}）` + (v.nextEvent ? `。预告突发：${EVENTS[v.nextEvent].name}，${EVENTS[v.nextEvent].brief}` : '') : '这是最后一项提案')
    ] : []);
    const tot = AI.totals(v.prestige, v.tracks), boss = Math.max.apply(null, tot);
    const odds = oddsNow();
    // 席位按钮只建一次，之后就地更新：整块重建会吞掉跨越刷新的点击，也会丢键盘焦点
    if ($('council').children.length !== 5) put($('council'), SEATS.map(i => el('button', 'seat', [], { type: 'button', 'data-seat': String(i), on: () => showSeat(i) })));
    SEATS.forEach(i => {
      let bd = '', cls = '';
      const sp = v.speeches[i];
      if (v.plays) {
        const s = v.stance ? v.stance[i] : v.plays[i].stance;
        bd = CARDS[v.plays[i].card].short + (s ? '·' + ST[s] : '') + (v.plays[i].pledge ? '·状' : ''); cls = s || '';
      } else if (v.locked[i]) { bd = '已锁定'; cls = 'lock'; const lk = cur.god && cur.table.state.round === v.round && cur.table.state.locks[i]; if (lk) bd = '锁:' + CARDS[lk.card].short + (lk.pledge ? '·状' : ''); } else if (sp) { bd = sp.skipped ? '跳过' : '称' + ST[sp.stance]; cls = sp.stance; }
      const c = ['seat']; if (v.plays && !v.stance) c.push('shown'); if (i === v.turn) c.push('turn'); if (i === me) c.push('me'); if (i === v.chair) c.push('chair'); if (v.hist && tot[i] === boss) c.push('lead');
      const left = 7 - v.played[i].length;
      const node = $('council').children[i];
      node.className = c.join(' ');
      node.setAttribute('aria-label', `${nameOf(i)}，${PARTIES[i].party}，总分 ${tot[i]}，手牌 ${left} 张，${bd}${i === v.chair ? '，首席' : ''}。查看详情`);
      put(node, [
        avatar(i), el('span', 'nm', nameOf(i)), el('span', 'pt', PARTIES[i].party),
        el('span', 'st num', [el('b', '', String(tot[i]).replace('-', '−')), '分 ', v.was && v.hist === v.round ? el('i', 'delta ' + (tot[i] > v.was[i] ? 'up' : tot[i] < v.was[i] ? 'down' : ''), sg(tot[i] - v.was[i])) : `${left}牌`]),
        el('span', 'st wide num', `民望${v.prestige[i]} 纲领${sg(tot[i] - v.prestige[i])}`),
        cur.done ? null : el('span', 'st wide num', `估计胜率 ${Math.round(odds[i] * 100)}%`),
        el('span', 'bd ' + cls, bd)
      ]);
    });
    renderMatrix();
    if (cur.waiting < 0) renderPanel(); // 入座后等待时也要刷新，否则结算后手牌还是旧的
  }
  function shiftText(label, p, o, event) {
    const d = G.trackShift(o, event), a = [[p.x, d[0]], [p.y, d[1]]]; if (o === 'against') a.reverse();
    return `${label}：` + a.map(x => TRACKS[x[0]] + sg(x[1])).join(' ');
  }
  function leanText(seat, p) {
    const v = cur.vis, ev = v.event, now = G.platformOf(seat, v.tracks);
    const f = G.platformOf(seat, G.tracksAfter(v.tracks, p, 'for', ev)) - now, a = G.platformOf(seat, G.tracksAfter(v.tracks, p, 'against', ev)) - now;
    return `对你的纲领分：通过 ${sg(f)}，否决 ${sg(a)}`;
  }
  function historyShown() { return cur.table.state.history.slice(0, cur.vis.hist); }
  function matrixTable(full) {
    const h = historyShown();
    return el('table', '', [
      el('thead', '', el('tr', '', [el('th', '', '回合')].concat(SEATS.map(i => el('th', '', nameOf(i))), el('th', '', '结果')))),
      el('tbody', '', h.slice().reverse().map(r => el('tr', '', [
        el('td', 'nw', full ? [`${r.round} ${r.mood}`, el('div', 'small dim', PROPOSALS[r.proposal - 1].title + (r.event ? `（${EVENTS[r.event].name}）` : ''))] : String(r.round))
      ].concat(SEATS.map(i => el('td', r.stance[i] ? 'c-' + r.stance[i] : 'dim', CARDS[r.plays[i].card].short + (full ? (r.plays[i].target !== null ? '→' + PARTIES[r.plays[i].target].mark : '') + (r.stance[i] ? ' ' + ST[r.stance[i]] : '') + (r.plays[i].pledge ? ' 状' : '') + ' ' + sg(r.net[i]) : ''))),
        el('td', 'nw ' + (r.outcome ? 'c-' + r.outcome : 'dim'), r.outcome === 'for' ? '通过' : r.outcome ? '否决' : '搁置')))))
    ]);
  }
  function renderMatrix() {
    const m = $('matrix'); if (m.dataset.k === `${gameNo}:${cur.vis.hist}:${mySeat()}`) return;
    m.dataset.k = `${gameNo}:${cur.vis.hist}:${mySeat()}`;
    put(m, [cur.vis.hist ? matrixTable(false) : el('p', 'small dim', '出牌历史会在第一回合结算后出现。蓝绿为支持，橙为反对。')]);
  }

  /* ---------- 渲染：记录流 ---------- */
  function bars(d) {
    const max = Math.max(10, d.forVol, d.againstVol);
    const bar = (k, n) => el('div', 'bar ' + k, [el('span', '', ST[k]), el('div', 'rail', (() => { const f = el('div', 'fill'); f.style.width = (n / max * 100) + '%'; return f; })()), el('b', 'num', String(n))]);
    return [bar('for', d.forVol), bar('against', d.againstVol)];
  }
  const verdict = o => (o === 'for' ? '提案通过' : o === 'against' ? '提案否决' : '提案搁置');
  function whyNode(e, phase) {
    if (!cur.god) return null;
    const t = cur.table.thoughts[`${e.round}:${phase}:${e.seat}`];
    if (!t) return null;
    return el('div', 'why', `［${t.level}·${EMOTIONS[t.emotion]}］${t.reason} 前三候选（按胜算排，数字为预期得分）：${t.top.map(x => `${x.label} ${x.value}`).join('，')}`);
  }
  function entryNode(e) {
    const d = e.data;
    if (e.kind === 'say') {
      const sp = d.type === 'speak', th = sp && cur.table.thoughts[`${e.round}:debate:${e.seat}`];
      const mood = th && th.emotion !== 'calm' && !cur.table.state.seats[e.seat].human ? el('span', 'emo ' + th.emotion, EMOTIONS[th.emotion]) : null;
      return el('div', 'ev say' + (sp ? '' : ' chat'), [avatar(e.seat), el('div', 'side', [
        el('div', 'who', [el('b', '', nameOf(e.seat)), mood, sp && !d.skipped ? el('span', 'tag ' + d.stance, ST[d.stance]) : null, sp && d.claim ? el('span', 'tag claim', '称出' + CARDS[d.claim].short) : null, sp ? null : el('span', '', e.seat < 0 ? '' : e.phase === 'review' ? '点评' : '插话')]),
        el('div', 'txt', e.text), sp ? whyNode(e, 'debate') : null
      ])]);
    }
    switch (d.type) {
      case 'agenda': {
        const p = PROPOSALS[d.proposal - 1];
        return el('div', 'ev agenda', [el('h3', '', `第 ${d.round} 回合　舆情${d.mood}`), el('p', '', `「${p.title.replace('「', '『').replace('」', '』')}」由${nameOf(d.chair)}首先发言。`), d.event ? el('p', 'evt', [el('b', '', '突发 ' + EVENTS[d.event].name), el('span', '', EVENTS[d.event].desc)]) : null].filter(Boolean));
      }
      case 'lockdetail': return el('div', 'ev sys', [e.text, whyNode(e, 'lock')]);
      case 'reveal': return el('div', 'ev box', [el('h3', '', '亮牌'), el('div', 'plays', d.plays.map((x, i) => el('div', '', [avatar(i), el('span', x.stance ? 'c-' + x.stance : 'dim', CARDS[x.card].name + (x.target !== null ? '→' + nameOf(x.target) : '') + (x.stance ? '，' + ST[x.stance] : '')), x.pledge ? el('span', 'tag claim', '军令状') : null])))]);
      case 'tally': return el('div', 'ev box', [
        el('div', 'verdict ' + (d.outcome || ''), verdict(d.outcome)), ...bars(d), el('p', 'small dim', e.text),
        el('details', '', [el('summary', '', '计算过程'), ...d.steps.map((s, k) => el('div', '', [el('h4', '', `${k + 1}. ${s.title}`), ...s.lines.map(l => el('p', '', l))]))])
      ]);
      case 'payout': return el('div', 'ev box', [el('h3', '', '民望结算'), el('div', 'pay', [].concat(...SEATS.map(i => [
        el('span', '', nameOf(i)), el('b', 'num ' + (d.net[i] > 0 ? 'up' : d.net[i] < 0 ? 'down' : ''), sg(d.net[i])),
        el('span', 'dim', d.items[i].map(x => `${x.label} ${sg(x.delta)}`).join('，') || '无变化')
      ]))), d.rested.length ? el('p', 'small dim', d.rested.map(nameOf).join('、') + ' 收回全部手牌。') : null, hindNode(e.round)]);
      case 'secrets': return el('div', 'ev box', [el('h3', '', '密令揭晓'), el('div', 'secrets', d.secrets.map((x, i) => el('div', '', [avatar(i), el('span', '', `${nameOf(i)}：${secretText(x)}`), el('b', d.got[i] ? 'up' : 'dim', d.got[i] ? '达成 +' + d.got[i] : '未达成')])))]);
      default: return el('div', 'ev sys', e.text);
    }
  }
  // kk 亲手出的牌，结算后告诉他有没有更好的出法
  function hindNode(round) {
    const me = mySeat(); if (me < 0) return null;
    if (!cur.table.state.log.some(e => e.round === round && e.seat === me && e.data.type === 'lockdetail' && e.data.byHuman)) return null;
    const h = G.hindsight(cur.table.state, round, me), p = h.play;
    return el('p', 'hind', h.gain > 0
      ? `事后看：打「${CARDS[p.card].name}」${p.target !== null ? '→' + nameOf(p.target) : ''}${p.stance ? '，' + ST[p.stance] : ''}，本回合能多拿 ${h.gain} 分（民望加纲领）。`
      : '事后看：这一手已经是本回合得分最高的出法。');
  }
  function appendEntry(e) {
    const s = $('stream');
    if (e.data.type === 'locked') { // 同一回合的锁定合并成一行
      const last = s.querySelector(`[data-lock="${e.round}"]`);
      if (last) last.textContent += '、' + nameOf(e.seat); else s.append(el('div', 'ev sys', '已锁定：' + nameOf(e.seat), { 'data-lock': String(e.round) }));
    } else s.append(entryNode(e));
    follow();
  }
  function follow() { const s = $('stream'); if (stick) { s.scrollTop = s.scrollHeight; $('latest').hidden = true; } else $('latest').hidden = false; lastTop = s.scrollTop; }
  function rebuildStream() {
    $('stream').replaceChildren();
    cur.table.state.log.slice(0, cur.cursor).forEach(e => { if (visible(e)) appendEntry(e); });
  }

  /* ---------- 渲染：操作区 ---------- */
  function renderPanel() {
    const p = $('panel'), me = mySeat();
    const key = document.activeElement && p.contains(document.activeElement) ? document.activeElement.dataset.k : null;
    p.className = 'panel' + (me < 0 ? ' idle-watch' : '');
    if (me < 0) {
      const t = cur.vis.tally, open = canBet(), v = cur.vis, b = cur.bet, lb = cur.lastBet;
      const count = v.speeches.some(Boolean) && !v.plays ? mouthCount(v) : '';
      // 内容没变就不重建，免得吞掉点击
      const sig = JSON.stringify([gameNo, v.tallyRound, v.round, open, b, lb, count, cur.done, cur.god]);
      if (p.dataset.k === sig) return;
      p.dataset.k = sig;
      const said = lb && lb.round === v.tallyRound ? (lb.hit ? `第 ${lb.round} 回合猜中了` + (stats.streak > 1 ? `，连中 ${stats.streak} 次` : '') : `第 ${lb.round} 回合没猜中`) : '';
      const info = cur.done ? '' : b ? '已押，亮牌前可以改。' + count : cur.god || v.round === cur.peekRound ? '看过隐藏信息的回合不能竞猜。' : said ? said + '。' + count : count || '猜猜这项提案的结果。';
      const quick = cur.done ? null : el('div', 'watch', [
        el('div', 'row', BETS.map(x => btn(x[1], () => placeBet(x[0]), 'bet-' + x[0], { disabled: !open, 'aria-pressed': String(!!b && b.pick === x[0]), 'data-k': 'b-' + x[0], 'aria-label': '竞猜：' + x[1] })).concat(rushBtn(), btn('入座', showJoin, 'primary', { 'data-k': 'join' }))),
        el('p', 'small dim', info)
      ]);
      put(p, [quick].concat(el('div', 'last', t ? [el('h3', '', `第 ${cur.vis.tallyRound} 回合声量`), ...bars(t), el('div', 'verdict ' + (t.outcome || ''), verdict(t.outcome))] : [el('p', 'dim', '你在旁听席。点任一代表，可以看手牌、纲领和言行记录。想下场随时点「入座」。')])));
      if (key) { const f = p.querySelector(`[data-k="${key}"]`); if (f && !f.disabled) f.focus({ preventScroll: true }); }
      return;
    }
    if (cur.waiting < 0) {
      const sig = JSON.stringify(['seat', gameNo, me, cur.vis.round, cur.vis.hist, cur.done]);
      if (p.dataset.k === sig) return;
      p.dataset.k = sig;
      put(p, [handNode(me, null), cur.done ? null : el('div', 'row', rushBtn('快进到我'))]); if (key) { const f = p.querySelector(`[data-k="${key}"]`); if (f) f.focus({ preventScroll: true }); }
      return;
    }
    p.dataset.k = '';
    const top = p.scrollTop;
    if (cur.table.state.phase === 'debate') put(p, debateForm(me)); else put(p, lockForm(me));
    p.scrollTop = top;
    if (key) { const f = p.querySelector(`[data-k="${key}"]`); if (f) f.focus({ preventScroll: true }); }
  }
  function rushBtn(text) { return btn(text || '快进', rush, '', { 'data-k': 'rush', 'aria-label': mySeat() < 0 ? '快进到亮牌或下一回合' : '快进到轮到我或亮牌' }); }
  function handNode(me, onPick) {
    const mood = cur.vis.mood, ev = cur.vis.event, played = cur.vis.played[me], f = cur.form;
    return el('div', 'hand', CARD_ORDER.map(c => {
      const used = played.includes(c), vol = G.moodVolume(c, mood, ev) || 0, up = vol > CARDS[c].vol || (c === 'please' && mood === '亢奋');
      return el('button', 'card' + (used ? ' used' : '') + (up ? ' up' : ''), [CARDS[c].short, el('b', 'num', String(vol))], {
        type: 'button', disabled: used, 'data-k': 'c-' + c, 'aria-pressed': f && f.card === c ? 'true' : 'false',
        title: CARDS[c].desc, 'aria-label': `${CARDS[c].name}，声量 ${vol}${used ? '，已打出' : ''}。${CARDS[c].desc}`,
        on: () => (onPick ? onPick(c) : openDlg(CARDS[c].name, [el('p', '', `声量 ${CARDS[c].vol}。${CARDS[c].desc}`)]))
      });
    }));
  }
  function stanceRow(f, list) {
    return el('div', 'row', list.map(s => btn(ST[s], () => { f.stance = s; if (f.extra && f.extra.startsWith('appeal')) f.extra = ''; renderPanel(); }, '', { 'aria-pressed': String(f.stance === s), 'data-k': 's-' + s })));
  }
  function adviceNode(me) {
    const a = cur.advice; if (!a) return null;
    return el('div', 'advice', [
      el('p', '', [el('b', '', '参谋建议　'), a.top.map((x, i) => `${i + 1}. ${x.label}（${x.value}）`).join('　')]),
      el('p', 'small dim', '括号里是预期得分，含纲领和留牌价值。排序还考虑了怎么拦住领先者。'),
      el('div', 'reads', a.reads.map(r => el('div', '', [avatar(r.seat), el('span', '', r.cards.map(c => `${CARDS[c.card].short} ${Math.round(c.p * 100)}%`).join('，') + `，${r.pf >= 0.5 ? '支持' : '反对'} ${Math.min(99, Math.round(Math.max(r.pf, 1 - r.pf) * 100))}%，守信 ${Math.round(r.trust * 100)}%` + (r.secret ? `，密令或为${r.secret.wish} ${Math.round(r.secret.p * 100)}%` : ''))])))
    ]);
  }
  function adviseBtn(me) { return btn(cur.advice ? '收起参谋' : '问参谋', () => { cur.advice = cur.advice ? null : cur.table.advise(me); renderPanel(); const p = $('panel'), a = p.querySelector('.advice'); if (a) p.scrollTop += a.getBoundingClientRect().top - p.getBoundingClientRect().top - 6; }, '', { 'data-k': 'advise', 'aria-expanded': String(!!cur.advice) }); }
  function autoBtn(me) { return btn('替我决定', () => humanAct(() => cur.table.auto(me)), '', { 'data-k': 'auto' }); }

  function debateForm(me) {
    const f = cur.form || (cur.form = { stance: 'undecided', tone: '', extra: '' });
    const facts = cur.table.factsFor(me), hand = G.handOf(cur.table.state.played[me]);
    const opts = [['', '不加']];
    const groups = [];
    groups.push(['宣称出牌', hand.map(c => ['claim:' + c, `我会出「${CARDS[c].name}」`])]);
    const sh = [];
    facts.callout.forEach((x, i) => sh.push(['callout:' + i, `点名${nameOf(x.target)}：说${x.slots['旧话']}却投${x.slots['实际']}`]));
    facts.calloutCard.forEach((x, i) => sh.push(['calloutCard:' + i, `点名${nameOf(x.target)}：说「${x.slots['牌']}」却出「${x.slots['实牌']}」`]));
    facts.remind.forEach((x, i) => sh.push(['remind:' + i, `提醒：${nameOf(x.target)}只剩${x.slots['数字']}张牌`]));
    facts.leader.forEach((x, i) => sh.push(['leader:' + i, `号召：拦住领先 ${x.slots['数字']} 分的${nameOf(x.target)}`]));
    facts.suspect.forEach((x, i) => sh.push(['suspect:' + i, `猜密令：${nameOf(x.target)}想${x.slots['密令']}`]));
    facts.appeal.forEach((x, i) => { if (x.stance === f.stance) sh.push(['appeal:' + i, `拉票：请${nameOf(x.target)}一起${ST[x.stance]}`]); });
    if (sh.length) groups.push(['喊话', sh]);
    const sel = el('select', '', opts.map(o => new Option(o[1], o[0])).concat(groups.map(g => { const og = el('optgroup', '', g[1].map(o => new Option(o[1], o[0]))); og.label = g[0]; return og; })), { on: ev => { f.extra = ev.target.value; }, 'data-k': 'extra' });
    sel.value = f.extra; if (sel.selectedIndex < 0) { sel.value = ''; f.extra = ''; }
    const tone = el('select', '', [new Option('平常', '')].concat(Object.keys(PERSONAS).map(k => new Option(PERSONAS[k].style, k))), { on: ev => { f.tone = ev.target.value; }, 'data-k': 'tone' });
    tone.value = f.tone;
    const speak = () => humanAct(() => {
      const sp = { stance: f.stance, claim: null, target: null, intent: 'stance', slots: {} };
      if (f.extra) {
        const [k, x] = f.extra.split(':');
        if (k === 'claim') { sp.claim = x; sp.intent = x === 'strong' ? 'bluff' : x === 'rest' ? 'claimRest' : 'claim'; } else { const fact = facts[k][+x]; sp.intent = k; sp.target = fact.target; sp.slots = fact.slots; }
      }
      cur.table.say(me, sp, f.tone || null);
    });
    return [
      el('h3', '', '轮到你发言。说的话不算数，但会被记住'),
      handNode(me, null), stanceRow(f, ['for', 'against', 'undecided']), adviceNode(me),
      el('div', 'two', [el('label', '', [el('span', '', '语气'), tone]), el('label', '', [el('span', '', '再加一句'), sel])]),
      el('div', 'row act', [btn('发言', speak, 'primary', { 'data-k': 'go' }), btn('跳过', () => humanAct(() => cur.table.act({ type: 'speak', seat: me, stance: 'undecided', skipped: true })), '', { 'data-k': 'skip' }), adviseBtn(me), autoBtn(me)])
    ];
  }
  function lockForm(me) {
    const f = cur.form || (cur.form = { card: null, stance: null, target: null, pledge: false });
    const kids = [el('h3', '', ['秘密选一张牌　', el('span', 'small dim', mouthCount(cur.vis))]), handNode(me, c => pickCard(c)), adviceNode(me)];
    const c = f.card ? CARDS[f.card] : null;
    if (c) {
      const ev = cur.vis.event, v = G.moodVolume(f.card, cur.vis.mood, ev);
      let pv = `当前声量 ${v}`;
      if (f.card === 'strong') pv += `，撞车后 ${RULES.clashVol}，被质询命中则为 0`;
      if (f.card === 'second') pv += '，被质询命中则为 0';
      if (f.card === 'please') pv += `，民望 +${cur.vis.mood === '亢奋' ? 2 : 1}`;
      kids.push(el('div', 'cardinfo', [el('b', '', c.name + '　'), c.desc, el('div', 'pv', pv)]));
      if (c.target) kids.push(el('div', 'row', SEATS.filter(i => i !== me).map(i => btn([nameOf(i)], () => { f.target = i; renderPanel(); }, '', { 'aria-pressed': String(f.target === i), 'data-k': 't-' + i, 'aria-label': '目标：' + nameOf(i) }))));
      if (f.card !== 'rest') {
        if (f.card === 'second') kids.push(el('p', 'small dim', '下面的立场只在对方打出附议或休会时生效。'));
        kids.push(stanceRow(f, ['for', 'against']));
        const st = cur.table.state;
        if (G.canPledge(st, me)) kids.push(btn(f.pledge ? `已立军令状，赢 ${RULES.vowWin} 赔 ${RULES.vowLoss}` : `立军令状：独占最高声量 +${RULES.vowWin}`, () => { f.pledge = !f.pledge; renderPanel(); }, 'vow', { 'aria-pressed': String(f.pledge), 'data-k': 'vow', title: '成为获胜方里唯一声量最高的人才算兑现' }));
        else if (cur.pledges) kids.push(el('p', 'small dim', st.pledged[me] ? `军令状已在第 ${st.pledged[me]} 回合用掉。` : `民望不足 ${RULES.vowLoss}，押不起军令状。`));
      }
    }
    const ready = c && (f.card === 'rest' || f.stance) && (!c.target || f.target !== null);
    const hint = !c ? '先选牌' : c.target && f.target === null ? '再选目标' : f.card !== 'rest' && !f.stance ? '再选立场' : '锁定';
    kids.push(el('div', 'row act', [btn(hint, () => humanAct(() => cur.table.act(Object.assign({ type: 'lock', seat: me, card: f.card, stance: f.card === 'rest' ? null : f.stance, target: f.target }, f.pledge && f.card !== 'rest' ? { pledge: true } : null))), 'primary', { disabled: !ready, 'data-k': 'go' }), adviseBtn(me), autoBtn(me)]));
    return kids;
  }

  function pickCard(c) { const f = cur.form; f.card = c; if (!CARDS[c].target) f.target = null; renderPanel(); if (window.innerWidth < 900) $('panel').scrollTop = $('panel').scrollHeight; } // 小屏上把目标和立场按钮滚进视野

  function renderControls() {
    const c = $('controls'), a = document.activeElement, key = a && c.contains(a) ? a.dataset.k : null;
    const me = mySeat(), noGod = me >= 0 && !cur.done;
    const sp = el('select', '', SPEEDS.map(s => new Option(s[1], s[0])), { 'aria-label': '速度', 'data-k': 'speed', on: ev => { cfg.speed = ev.target.value; save('settings', cfg); resume(); } });
    sp.value = cfg.speed;
    put(c, [
      btn(cur.paused ? '继续' : '暂停', () => { cur.paused = !cur.paused; cur.rush = false; if (cur.paused) clearTimer(); else resume(); renderControls(); }, '', { disabled: cur.done, 'data-k': 'pause' }),
      btn('单步', () => { cur.paused = true; cur.rush = false; if (cur.waiting < 0) tick(); if (cur) renderControls(); }, '', { disabled: cur.done || cur.waiting >= 0, 'data-k': 'step' }),
      sp,
      btn('重开', showRestart, '', { 'data-k': 'again' }),
      btn(cur.god ? '上帝' : '悬念', () => { cur.god = !cur.god; if (cur.god && !cur.done) { cur.sawGod = true; cur.peekRound = cur.vis.round; if (cur.bet) cur.bet = null; } else if (!cur.done) cur.peekRound = cur.vis.round; rebuildStream(); renderAll(); }, '', { disabled: noGod, 'aria-pressed': String(cur.god), 'data-k': 'god', 'aria-label': `视角：${cur.god ? '上帝' : '悬念'}，点击切换`, title: noGod ? '参与对局时不能使用上帝视角，终局后开放' : '切换悬念／上帝视角' }),
      btn('记录', showRecords, '', { 'data-k': 'rec' })
    ]);
    if (key) { const f = c.querySelector(`[data-k="${key}"]`); if (f && !f.disabled) f.focus(); }
  }

  /* ---------- 弹窗 ---------- */
  function openDlg(title, kids) {
    const d = $('dlg');
    put(d, [el('div', 'head', [el('h2', '', title), btn('关闭', closeDlg)]), el('div', 'body', kids)]);
    if (!d.open) d.showModal();
    d.scrollTop = 0;
  }
  function closeDlg() { const d = $('dlg'); if (d.open) d.close(); }

  function showSeat(i) {
    const v = cur.vis, p = PARTIES[i], me = mySeat(), hand = G.handOf(v.played[i]), seat = cur.table.state.seats[i];
    const kids = [
      el('p', '', `${p.party}。「${p.motto}」`),
      el('p', '', '纲领：' + p.coef.map((c, k) => (c ? `${TRACKS[k]} ×${String(c).replace('-', '−')}` : null)).filter(Boolean).join('，')),
      el('p', '', `民望 ${v.prestige[i]}，纲领分 ${sg(G.platformOf(i, v.tracks))}，剩余手牌 ${hand.length} 张：${hand.map(c => CARDS[c].short).join('、')}`),
      cur.pledges ? el('p', '', v.pledged[i] ? `军令状：第 ${v.pledged[i]} 回合已用` : '军令状：还没用') : null,
      secretNode(i),
      el('h3', '', '最近三回合')
    ];
    const h = historyShown().slice(-3).reverse();
    kids.push(h.length ? el('div', 'scroll', el('table', '', [
      el('thead', '', el('tr', '', ['回合', '说了什么', '做了什么'].map(x => el('th', '', x)))),
      el('tbody', '', h.map(r => {
        const s = r.speeches[i], y = r.plays[i];
        return el('tr', '', [el('td', '', String(r.round)),
          el('td', '', s.skipped ? '跳过发言' : ST[s.stance] + (s.claim ? `，称出「${CARDS[s.claim].name}」` : '')),
          el('td', '', `「${CARDS[y.card].name}」` + (y.target !== null ? `→${nameOf(y.target)}` : '') + (r.stance[i] ? `，${ST[r.stance[i]]}` : ''))]);
      }))
    ])) : el('p', 'dim', '还没有记录。'));
    if (!cur.done) {
      if (seat.human) kids.push(btn('离席，交还 AI', () => { closeDlg(); leave(i); }));
      else kids.push(btn(me >= 0 ? '换到这个席位' : '接管这个席位', () => { if (cur.sawGod) confirmTake(i); else { closeDlg(); take(i); } }, 'primary'));
    }
    openDlg(nameOf(i), kids);
  }
  function secretNode(i) {
    const all = cur.table.state.secrets; if (!all) return null;
    if (i === mySeat() || cur.god || cur.done) return el('p', 'secret', [el('b', '', '密令　'), secretLine(all[i], cur.vis.tracks)]);
    // 旁听时直接给出推断；入座后只列可能性，想要概率得问参谋
    const post = mySeat() < 0 ? AI.readSecrets(historyShown())[i] : null;
    return el('div', '', [el('h3', '', '密令只可能是这四条之一'), el('ul', 'guess', SECRETS[i].map((x, k) => el('li', '', secretText(x) + (post ? `　${Math.round(post[k] * 100)}%` : '')))), el('p', 'small dim', post ? '百分比由公开投票推断，不是答案。' : '留意他在这几条轨上怎么投票。')]);
  }
  function showJoin() {
    const v = cur.vis, tot = AI.totals(v.prestige, v.tracks), odds = oddsNow();
    openDlg('坐到哪一席', [
      el('p', 'dim', '马上接手，民望、手牌和国策都照旧。这一步 AI 已经做完的，从下一步开始由你来。'),
      ...SEATS.slice().sort((a, b) => tot[b] - tot[a]).map(i => btn([avatar(i), el('span', '', [el('b', '', `${nameOf(i)}，${PARTIES[i].party}`), el('span', 'small dim', `总分 ${String(tot[i]).replace('-', '−')}，手牌 ${7 - v.played[i].length} 张，估计胜率 ${Math.round(odds[i] * 100)}%`)])],
        () => { if (cur.sawGod) confirmTake(i); else { closeDlg(); take(i); } }, 'joinrow'))
    ]);
  }
  function confirmTake(i) {
    openDlg('接管席位', [el('p', '', '你已看过隐藏信息。仍要接管吗？接管后上帝视角会关闭，终局后重新开放。'), el('div', 'row', [btn('仍然接管', () => { closeDlg(); take(i); }, 'primary'), btn('算了', closeDlg)])]);
  }
  function take(i) {
    if (cur.done) return;
    if (cur.table.state.phase === 'over') { openDlg('来晚一步', [el('p', '', '最后一回合已经结算，本局没有席位可坐了。下一局可以在开局页先选好座位。')]); return; }
    const me = mySeat();
    if (me >= 0) { cur.table.leaveSeat(me); if (cur.secrets) cur.sawGod = true; } // 已经知道那一席的密令
    cur.table.takeSeat(i, 'kk');
    afterSeatChange();
  }
  function leave(i) { if (cur.done || cur.table.state.phase === 'over') return; cur.table.leaveSeat(i); if (cur.secrets) cur.sawGod = true; afterSeatChange(); }
  function afterSeatChange() {
    cur.god = false; cur.rush = false; cur.waiting = -1; cur.form = null; cur.bet = null; cur.advice = null; stick = true;
    cfg.seat = mySeat(); save('settings', cfg);
    rebuildStream(); renderAll(); saveGame();
    if (cur.paused) { if (mySeat() >= 0) { cur.paused = false; renderControls(); } }
    resume();
  }

  function showRestart() {
    const seed = cur.table.seed, seat = cfg.seat, same = { difficulty: cur.table.difficulty, events: cur.events, secrets: cur.secrets, pledges: cur.pledges };
    openDlg('重开一局', [
      el('p', 'dim', `本局种子：${seed}`),
      btn('新的一局，设置不变', () => startGame(newSeed(), seat), 'primary'),
      btn('用同一种子再来', () => startGame(seed, seat, same)),
      btn('回到开局页', toSetup)
    ]);
  }
  function showRecords() {
    openDlg('记录', [
      el('h3', '', '本局出牌'), cur.vis.hist ? el('div', 'scroll', matrixTable(true)) : el('p', 'dim', '第一回合还没有结算。'),
      el('h3', '', '历史战绩'),
      el('p', '', `共完成 ${stats.games} 局。` + PARTIES.map((p, i) => `${p.name} ${stats.wins[i]} 胜`).join('，') + '。'),
      el('p', '', `kk 入座 ${stats.kkGames} 局，获胜 ${stats.kkWins} 局。`),
      el('p', '', `旁听竞猜 ${stats.bets} 次，猜中 ${stats.betHits} 次，最长连中 ${stats.bestStreak} 次。`),
      el('p', 'small dim', `种子 ${cur.table.seed}，难度 ${DIFFICULTY[cur.table.difficulty].name}`),
      btn('怎么玩', showRules)
    ]);
  }
  function autoCheck(onChange) {
    return el('label', 'check', [el('input', '', null, { type: 'checkbox', checked: cfg.autoplay, on: ev => { cfg.autoplay = ev.target.checked; save('settings', cfg); if (onChange) onChange(); } }), '自动连播：全 AI 对局结束 8 秒后开新局']);
  }
  function showResult() {
    const r = cur.table.state.result, aw = G.awards(cur.table.state), count = el('p', 'dim', '', { role: 'status' });
    const canAuto = mySeat() < 0;
    let left = 8;
    const run = () => {
      if (!cfg.autoplay || !canAuto || !$('dlg').open) { clearTimer(); count.textContent = ''; return; }
      if (left <= 0) { startGame(newSeed(), -1, { god: cur.god }); return; }
      count.textContent = `${left} 秒后开始下一局`; left--;
      schedule(run, 1000);
    };
    openDlg('议会闭幕', [
      el('p', 'verdict', r.reason + '。'),
      el('div', 'scroll', el('table', '', [
        el('thead', '', el('tr', '', ['', '代表', '民望', '纲领', cur.secrets ? '密令' : null, '总分'].filter(x => x !== null).map(x => el('th', '', x)))),
        el('tbody', '', r.ranking.map((i, k) => el('tr', r.winners.includes(i) ? 'win' : '', [el('td', 'num', r.winners.includes(i) ? '胜' : String(k + 1)), el('td', '', `${nameOf(i)}（${PARTIES[i].party}）`), el('td', 'num', String(r.scores[i].prestige)), el('td', 'num', sg(r.scores[i].platform)), cur.secrets ? el('td', 'num', r.scores[i].secret ? '+' + r.scores[i].secret : '0') : null, el('td', 'num', String(r.scores[i].total).replace('-', '−'))])))
      ])),
      turnNode(),
      raceNode(),
      aw.length ? el('div', '', [el('h3', '', '本届奖项'), el('ul', 'awards', aw.map(a => el('li', '', [el('b', '', a.title), ` ${a.seats.map(nameOf).join('、')}：${a.text}`])))]) : null,
      el('p', 'dim', '国策终值：' + TRACKS.map((t, k) => `${t} ${sg(cur.table.state.tracks[k])}`).join('，')),
      el('div', 'row', [
        btn('再来一局', () => startGame(newSeed(), cfg.seat), 'primary'),
        btn('复盘（看决策理由）', () => { closeDlg(); clearTimer(); cur.god = true; stick = false; rebuildStream(); renderAll(); $('stream').scrollTop = 0; }),
        btn('回到开局页', toSetup)
      ]),
      canAuto ? autoCheck(() => { left = 8; run(); }) : null, count
    ]);
    run();
  }
  function turnNode() {
    const t = AI.turningPoint(cur.table.state); if (!t || t.to - t.from < 0.1) return null;
    const h = cur.table.state.history[t.round - 1], pc = x => Math.round(Math.min(0.99, x) * 100) + '%';
    return el('div', '', [el('h3', '', '转折点'), el('p', '', `第 ${t.round} 回合「${PROPOSALS[h.proposal - 1].title.replace('「', '『').replace('」', '』')}」，${verdict(h.outcome)}。${nameOf(t.seat)}打出「${CARDS[h.plays[t.seat].card].name}」${h.plays[t.seat].pledge ? '并立了军令状' : ''}，估计胜率从 ${pc(t.from)} 升到 ${pc(t.to)}。`)]);
  }
  /* 走势：每席一格，粗线是本人，细线是其他四席；同一把尺 */
  function raceNode() {
    const s = cur.table.state, rows = [SEATS.map(() => RULES.startPrestige)].concat(s.history.map(h => AI.totals(h.prestige, h.tracks)));
    const all = [].concat(...rows), lo = Math.min(0, ...all), hi = Math.max(...all), W = 150, H = 56, n = rows.length - 1;
    const X = k => 5 + k / n * (W - 10), Y = v => H - 5 - (v - lo) / (hi - lo) * (H - 10);
    const svg = (tag, at) => { const x = document.createElementNS(SVG, tag); for (const k in at) x.setAttribute(k, at[k]); return x; };
    const line = (i, cls) => svg('polyline', { class: cls, points: rows.map((r, k) => `${X(k).toFixed(1)},${Y(r[i]).toFixed(1)}`).join(' ') });
    const outs = [], marks = [], says = i => k => `${k ? '第 ' + k + ' 回合后' : '开局'} ${String(rows[k][i]).replace('-', '−')} 分`;
    const show = k => outs.forEach((o, i) => { o.textContent = says(i)(k); marks[i].setAttribute('cx', X(k)); marks[i].setAttribute('cy', Y(rows[k][i])); });
    const cells = SEATS.map(i => {
      const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${nameOf(i)}各回合分数：${rows.map(r => r[i]).join('、')}` });
      g.append(svg('line', { class: 'zero', x1: 0, x2: W, y1: Y(0), y2: Y(0) }), ...SEATS.filter(j => j !== i).map(j => line(j, 'other')), line(i, 'self'));
      marks[i] = svg('circle', { r: 4, class: 'dot' }); g.append(marks[i]);
      const at = ev => { const b = g.getBoundingClientRect(); show(Math.max(0, Math.min(n, Math.round(((ev.clientX - b.left) / b.width * W - 5) / (W - 10) * n)))); };
      g.addEventListener('pointermove', at); g.addEventListener('pointerdown', at); g.addEventListener('pointerleave', () => show(n));
      outs[i] = el('span', 'small dim num', '');
      return el('div', 'cell', [el('div', 'cap', [avatar(i), el('b', '', nameOf(i))]), g, outs[i]]);
    });
    show(n);
    return el('div', '', [el('h3', '', '分数走势'), el('p', 'small dim', '粗线是本人，细线是其他四席。移到线上看每回合的分数。' + (cur.secrets ? '不含密令分。' : '')), el('div', 'race', cells)]);
  }
  function showRules() {
    const ul = a => el('ul', '', a.map(x => el('li', '', x)));
    openDlg('怎么玩', [
      el('p', '', '五个党派，十项提案。十回合后，民望、纲领分、密令分相加，最高者获胜。每人开局 3 民望，手牌完全相同，出过的牌全部公开。'),
      el('h3', '', '一个回合'),
      el('ol', '', [
        '公布舆情和提案，并预告下一项提案。', '从首席起依次发言，可以说真话，也可以说假话。', '每人秘密选一张牌和立场。',
        '同时亮牌，声量高的一方获胜；相等则搁置，国策轨不变。', '获胜方中声量大于 0 的人各得 1 民望，唯一声量最高的人再得 1。'
      ].map(x => el('li', '', x))),
      el('p', '', '支持方胜：第一条轨 +2，第二条轨 −1。反对方胜：第二条轨 +1，第一条轨 −1。轨道范围 −3 到 +3。'),
      el('h3', '', '七张牌'), ul(CARD_ORDER.map(c => `${CARDS[c].name}（声量 ${CARDS[c].vol}）：${CARDS[c].desc}`)),
      el('p', '', '打出的牌留在桌上，打「休会」才能收回。'),
      el('h3', '', '舆情'), ul(Object.keys(MOODS).map(m => `${m}：${MOODS[m]}`)),
      el('h3', '', '突发事件'), el('p', '', `第 ${RULES.eventRounds.join('、')} 回合各有一件，提前一回合预告。可以在开局页关掉。`), ul(Object.keys(EVENTS).map(k => `${EVENTS[k].name}：${EVENTS[k].desc}`)),
      el('h3', '', '密令'), el('p', '', `开局时每人暗中领一条密令，要求某条国策轨的终值不低于 +${RULES.secretHigh}，或不高于 −${-RULES.secretLow}。达成加 ${RULES.secretPoints} 分，闭幕时才揭晓。`),
      el('p', '', '密令只会落在自己纲领不涉及的两条轨上，所以每人只有四种可能，点代表就能看到。谁总在不相干的提案上较真，谁就露了馅。议会席位上显示的分数不含密令。可以在开局页关掉。'),
      el('h3', '', '军令状'), el('p', '', `每人每局一次，锁牌时秘密立下，亮牌时公开。如果你成为获胜方里唯一声量最高的人，额外得 ${RULES.vowWin} 民望；否则失 ${RULES.vowLoss}。休会时不能立，民望不足 ${RULES.vowLoss} 也不能立。撞车、被质询、同边有人声量相同，都会让它落空。可以在开局页关掉。`),
      el('h3', '', '旁听竞猜'), el('p', '', '观战时，亮牌前可以押提案通过、否决还是搁置。只记战绩，不影响对局。'),
      el('h3', '', '党派纲领'), ul(PARTIES.map(p => `${p.name}（${p.party}）：` + p.coef.map((c, k) => (c ? `${TRACKS[k]} ×${String(c).replace('-', '−')}` : null)).filter(Boolean).join('，'))),
      el('p', '', '平分时先比纲领分，再比民望，仍相同则并列。'),
      el('h3', '', '键盘'), ul(['1–7 选牌；选「附议」「质询」后按 Q W E R 选目标', 'Z 支持，X 反对，C 未定', 'V 立军令状或收回', 'Enter 发言或锁定，H 问参谋', 'P 暂停或继续，N 单步，F 快进', '旁听时 1 押通过，2 押否决，3 押搁置，J 入座'])
    ]);
  }

  /* ---------- 开局页 ---------- */
  function renderSetup() {
    const radio = (v, kids) => el('label', '', [el('input', '', null, { type: 'radio', name: 'seat', value: String(v), checked: cfg.seat === v, on: () => { cfg.seat = v; save('settings', cfg); } })].concat(kids));
    const diff = el('select', '', Object.keys(DIFFICULTY).map(k => new Option(DIFFICULTY[k].name, k)), { on: ev => { cfg.difficulty = ev.target.value; save('settings', cfg); } }); diff.value = cfg.difficulty;
    const speed = el('select', '', SPEEDS.map(s => new Option(s[1], s[0])), { on: ev => { cfg.speed = ev.target.value; save('settings', cfg); } }); speed.value = cfg.speed;
    const seed = el('input', '', null, { type: 'text', maxLength: 24, placeholder: '留空则随机', autocomplete: 'off' });
    const go = () => startGame(seed.value.trim(), cfg.seat);
    seed.addEventListener('keydown', ev => { if (ev.key === 'Enter') go(); });
    const saved = savedGame();
    put($('setup'), [
      el('h1', '', '火星议会'),
      el('p', 'lead', '殖民地第一届议会开幕，五个党派要表决十项荒唐又要命的提案。所有人的手牌一模一样，赢的关键是猜中别人这回合不会出什么。'),
      saved ? el('div', 'saved', [el('span', '', `有一局没开完：第 ${saved.round} 回合，${saved.seat >= 0 ? 'kk 坐' + PARTIES[saved.seat].party : '旁听中'}。`), btn('接着开', resumeSaved, 'primary')]) : null,
      el('fieldset', '', [el('legend', '', '你坐哪里'), el('div', 'pick', [
        radio(-1, [avatar(-1), el('span', '', [el('b', '', '我只观战'), el('span', 'small dim', '五位 AI 代表自己开完整场会，中途也能接管')])])
      ].concat(PARTIES.map((p, i) => radio(i, [avatar(i), el('span', '', [el('b', '', `${p.name}，${p.party}`), el('span', 'small dim', p.coef.map((c, k) => (c ? `${TRACKS[k]} ×${String(c).replace('-', '−')}` : null)).filter(Boolean).join('，'))])]))))]),
      el('div', 'opts', [el('label', '', [el('span', '', 'AI 难度'), diff]), el('label', '', [el('span', '', '速度'), speed]), el('label', '', [el('span', '', '随机种子'), seed])]),
      el('label', 'check', [el('input', '', null, { type: 'checkbox', checked: cfg.events, on: ev => { cfg.events = ev.target.checked; save('settings', cfg); } }), '突发事件：四个回合会临时改规则，提前预告']),
      el('label', 'check', [el('input', '', null, { type: 'checkbox', checked: cfg.secrets, on: ev => { cfg.secrets = ev.target.checked; save('settings', cfg); } }), '密令：每人暗中多一个目标，闭幕时揭晓']),
      el('label', 'check', [el('input', '', null, { type: 'checkbox', checked: cfg.pledges, on: ev => { cfg.pledges = ev.target.checked; save('settings', cfg); } }), '军令状：每人每局可押一次民望，赌自己声量最高']),
      autoCheck(),
      el('div', 'row go', [btn('开始', go, 'primary'), btn('怎么玩', showRules, 'grow')])
    ]);
  }

  $('stream').addEventListener('scroll', () => {
    // 只有真的往上翻才停止跟随；版面变化引起的滚动不算
    const s = $('stream'), near = s.scrollHeight - s.scrollTop - s.clientHeight < 40;
    if (near) stick = true; else if (s.scrollTop < lastTop - 2) stick = false;
    lastTop = s.scrollTop;
    if (stick) $('latest').hidden = true;
  });
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => { if (stick) $('stream').scrollTop = $('stream').scrollHeight; }).observe($('stream'));
  $('latest').addEventListener('click', () => { stick = true; $('latest').hidden = true; $('stream').scrollTop = $('stream').scrollHeight; });
  document.addEventListener('keydown', ev => {
    if (!cur || $('game').hidden || $('dlg').open || ev.ctrlKey || ev.metaKey || ev.altKey || ev.repeat) return;
    const tag = ev.target.tagName; if (tag === 'INPUT' || tag === 'SELECT') return;
    const k = ev.key.toLowerCase();
    if (k === 'enter' && (tag === 'BUTTON' || tag === 'SUMMARY')) { // 焦点在选项上时 Enter 仍归按钮，选牌、选立场后除外
      if (!/^[cst]-/.test(ev.target.dataset.k || '')) return;
    }
    const press = key => { const b = document.querySelector(`#panel [data-k="${key}"], #controls [data-k="${key}"]`); if (b && !b.disabled) { ev.preventDefault(); b.click(); } };
    if (k === 'p') press('pause'); else if (k === 'n') press('step'); else if (k === 'f') press('rush');
    if (mySeat() < 0) { if (k === 'j') press('join'); else if (k >= '1' && k <= '3') press('b-' + BETS[k - 1][0]); return; }
    if (cur.waiting < 0) return;
    if (k === 'enter') press('go'); else if (k === 'h') press('advise');
    else if (k === 'z') press('s-for'); else if (k === 'x') press('s-against'); else if (k === 'c') press('s-undecided'); else if (k === 'v') press('vow');
    else if (k >= '1' && k <= '7' && cur.table.state.phase === 'lock') press('c-' + CARD_ORDER[k - 1]);
    else if ('qwer'.includes(k) && k.length === 1) press('t-' + SEATS.filter(i => i !== cur.waiting)['qwer'.indexOf(k)]);
  });
  // 关闭结算窗时取消连播倒计时
  $('dlg').addEventListener('close', () => { if (cur && cur.done) clearTimer(); });

  renderSetup();
  NS.ui = { get current() { return cur; }, startGame, resumeSaved };
})(window);
