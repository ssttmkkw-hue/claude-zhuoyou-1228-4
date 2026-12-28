/* 火星议会 · 界面与对局调度 */
(function (root) {
  const NS = root.MarsCouncil;
  const D = NS.data, G = NS.game, AI = NS.ai, DLG = NS.dialogue;
  const { TRACKS, PARTIES, CARDS, CARD_ORDER, PROPOSALS, MOODS, RULES, PERSONAS, DIFFICULTY, EMOTIONS } = D;
  const $ = id => document.getElementById(id);
  const SEATS = [0, 1, 2, 3, 4], sg = G.sign, ST = G.STANCE;
  const MOOD_BRIEF = { '亢奋': '讨好+1', '愤怒': '段子+2', '焦虑': '数据+2', '疲惫': '无加成' };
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

  const cfg = load('settings', { seat: -1, difficulty: 'normal', speed: '1', autoplay: false });
  if (!DIFFICULTY[cfg.difficulty]) cfg.difficulty = 'normal';
  if (!SPEEDS.some(s => s[0] === cfg.speed)) cfg.speed = '1';
  if (![-1, 0, 1, 2, 3, 4].includes(cfg.seat)) cfg.seat = -1;
  const stats = load('stats', { games: 0, wins: [0, 0, 0, 0, 0], kkGames: 0, kkWins: 0 });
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
  function startGame(seed, seat) {
    clearTimer(); gameNo++; closeDlg();
    const seats = SEATS.map(i => (i === seat ? { name: 'kk', human: true } : {}));
    cur = {
      table: AI.createTable({ seed: seed || newSeed(), seats, difficulty: cfg.difficulty }),
      cursor: 0, paused: false, god: false, sawGod: false, waiting: -1, done: false, form: null,
      vis: { round: 0, mood: '', proposal: 0, next: null, chair: -1, tracks: [0, 0, 0, 0, 0], prestige: SEATS.map(() => RULES.startPrestige), played: SEATS.map(() => []), speeches: SEATS.map(() => null), locked: SEATS.map(() => false), plays: null, stance: null, hist: 0, tally: null, turn: -1 }
    };
    $('setup').hidden = true; $('game').hidden = false;
    $('stream').replaceChildren(); stick = true; $('latest').hidden = true;
    renderAll(); tick();
  }
  function toSetup() { clearTimer(); gameNo++; closeDlg(); cur = null; $('game').hidden = true; renderSetup(); $('setup').hidden = false; window.scrollTo(0, 0); }

  function visible(e) { return e.visibleTo === 'all' || cur.god || e.visibleTo.includes(mySeat()); }

  function delayOf(e) {
    const t = e.data.type;
    if (cfg.speed === '0') return 0;
    let ms = 1500;
    if (e.kind === 'say') ms = Math.min(3500, 900 + 45 * e.text.length);
    else if (t === 'locked' || t === 'lockdetail') ms = cur.god ? 900 : 280;
    else if (t === 'agenda' || t === 'reveal' || t === 'tally' || t === 'payout') ms = 3200;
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
        appendEntry(e);
        renderBoard();
        if (e.data.type === 'over') { finish(); return; }
        if (!cur.paused) schedule(tick, delayOf(e));
        return;
      }
      const r = cur.table.next();
      if (r === 'human') { cur.waiting = cur.table.waitingSeat(); cur.form = null; cur.vis.turn = cur.waiting; renderAll(); return; }
      if (r === 'over') { finish(); return; }
    }
  }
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
    save('stats', stats);
    renderAll(); showResult();
  }

  /* ---------- 已播出的局面（只由已经显示的事件推进） ---------- */
  function applyEntry(v, e) {
    const d = e.data;
    switch (d.type) {
      case 'agenda':
        Object.assign(v, { round: d.round, mood: d.mood, proposal: d.proposal, next: d.next, chair: d.chair, plays: null, stance: null, speeches: SEATS.map(() => null), locked: SEATS.map(() => false), turn: d.chair }); break;
      case 'speak': v.speeches[e.seat] = d; v.turn = (e.seat + 1) % 5 === v.chair ? -1 : (e.seat + 1) % 5; break;
      case 'locked': v.locked[e.seat] = true; v.turn = -1; break;
      case 'reveal': v.plays = d.plays; break;
      case 'tally': v.tally = d; v.tallyRound = e.round; v.stance = d.stance; v.tracks = d.tracks; break;
      case 'payout': v.prestige = d.prestige; v.played = d.played; v.hist = e.round; break;
    }
  }

  /* ---------- 渲染：版面 ---------- */
  function renderAll() { renderBoard(); renderPanel(); renderControls(); }
  function renderBoard() {
    const v = cur.vis, me = mySeat();
    $('game').classList.toggle('acting', cur.waiting >= 0);
    put($('top'), [
      el('b', '', '火星议会'), el('span', 'num', `第 ${v.round}/${RULES.rounds} 回合`),
      el('div', 'mood', [el('b', '', `舆情 ${v.mood}`), el('span', 'full', ' ' + (MOODS[v.mood] || '')), el('span', 'brief', ' ' + (MOOD_BRIEF[v.mood] || ''))])
    ]);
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
        el('span', 'f', `支持胜：${TRACKS[p.x]}+2 ${TRACKS[p.y]}−1`), el('span', 'a', `反对胜：${TRACKS[p.y]}+1 ${TRACKS[p.x]}−1`)
      ]),
      me >= 0 ? el('div', 'small dim', leanText(me, p)) : null,
      el('div', 'next', n ? `下一项：${n.title}（${TRACKS[n.x]}／${TRACKS[n.y]}）` : '这是最后一项提案')
    ] : []);
    const tot = AI.totals(v.prestige, v.tracks);
    put($('council'), SEATS.map(i => {
      let bd = '', cls = '';
      const sp = v.speeches[i];
      if (v.plays) {
        const s = v.stance ? v.stance[i] : v.plays[i].stance;
        bd = CARDS[v.plays[i].card].short + (s ? '·' + ST[s] : ''); cls = s || '';
      } else if (v.locked[i]) { bd = '已锁定'; cls = 'lock'; const lk = cur.god && cur.table.state.round === v.round && cur.table.state.locks[i]; if (lk) bd = '锁:' + CARDS[lk.card].short; } else if (sp) { bd = sp.skipped ? '跳过' : '称' + ST[sp.stance]; cls = sp.stance; }
      const c = ['seat']; if (i === v.turn) c.push('turn'); if (i === me) c.push('me'); if (i === v.chair) c.push('chair');
      const left = 7 - v.played[i].length;
      return el('button', c.join(' '), [
        avatar(i), el('span', 'nm', nameOf(i)), el('span', 'pt', PARTIES[i].party),
        el('span', 'st num', [el('b', '', String(tot[i]).replace('-', '−')), '分 ', `${left}牌`]),
        el('span', 'st wide num', `民望 ${v.prestige[i]}　纲领 ${sg(tot[i] - v.prestige[i])}`),
        el('span', 'bd ' + cls, bd)
      ], { type: 'button', on: () => showSeat(i), 'aria-label': `${nameOf(i)}，${PARTIES[i].party}，总分 ${tot[i]}，手牌 ${left} 张，${bd}${i === v.chair ? '，首席' : ''}。查看详情` });
    }));
    renderMatrix();
    if (me < 0) renderPanel();
  }
  function leanText(seat, p) {
    const v = cur.vis, now = G.platformOf(seat, v.tracks);
    const f = G.platformOf(seat, G.tracksAfter(v.tracks, p, 'for')) - now, a = G.platformOf(seat, G.tracksAfter(v.tracks, p, 'against')) - now;
    return `对你的纲领分：通过 ${sg(f)}，否决 ${sg(a)}`;
  }
  function historyShown() { return cur.table.state.history.slice(0, cur.vis.hist); }
  function matrixTable(full) {
    const h = historyShown();
    return el('table', '', [
      el('thead', '', el('tr', '', [el('th', '', '回合')].concat(SEATS.map(i => el('th', '', nameOf(i))), el('th', '', '结果')))),
      el('tbody', '', h.slice().reverse().map(r => el('tr', '', [
        el('td', 'nw', full ? [`${r.round} ${r.mood}`, el('div', 'small dim', PROPOSALS[r.proposal - 1].title)] : String(r.round))
      ].concat(SEATS.map(i => el('td', r.stance[i] ? 'c-' + r.stance[i] : 'dim', CARDS[r.plays[i].card].short + (full ? (r.plays[i].target !== null ? '→' + PARTIES[r.plays[i].target].mark : '') + (r.stance[i] ? ' ' + ST[r.stance[i]] : '') + ' ' + sg(r.net[i]) : ''))),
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
    return el('div', 'why', `［${t.level}·${EMOTIONS[t.emotion]}］${t.reason} 前三候选：${t.top.map(x => `${x.label} ${x.value}`).join('，')}`);
  }
  function entryNode(e) {
    const d = e.data;
    if (e.kind === 'say') {
      const sp = d.type === 'speak';
      return el('div', 'ev say' + (sp ? '' : ' chat'), [avatar(e.seat), el('div', 'side', [
        el('div', 'who', [el('b', '', nameOf(e.seat)), sp && !d.skipped ? el('span', 'tag ' + d.stance, ST[d.stance]) : null, sp && d.claim ? el('span', 'tag claim', '称出' + CARDS[d.claim].short) : null, sp ? null : el('span', '', e.seat < 0 ? '' : e.phase === 'review' ? '点评' : '插话')]),
        el('div', 'txt', e.text), sp ? whyNode(e, 'debate') : null
      ])]);
    }
    switch (d.type) {
      case 'agenda': {
        const p = PROPOSALS[d.proposal - 1];
        return el('div', 'ev agenda', [el('h3', '', `第 ${d.round} 回合　舆情${d.mood}`), el('p', '', `「${p.title}」由${nameOf(d.chair)}首先发言。`)]);
      }
      case 'lockdetail': return el('div', 'ev sys', [e.text, whyNode(e, 'lock')]);
      case 'reveal': return el('div', 'ev box', [el('h3', '', '亮牌'), el('div', 'plays', d.plays.map((x, i) => el('div', '', [avatar(i), el('span', x.stance ? 'c-' + x.stance : 'dim', CARDS[x.card].name + (x.target !== null ? '→' + nameOf(x.target) : '') + (x.stance ? '，' + ST[x.stance] : ''))])))]);
      case 'tally': return el('div', 'ev box', [
        el('div', 'verdict ' + (d.outcome || ''), verdict(d.outcome)), ...bars(d), el('p', 'small dim', e.text),
        el('details', '', [el('summary', '', '计算过程'), ...d.steps.map((s, k) => el('div', '', [el('h4', '', `${k + 1}. ${s.title}`), ...s.lines.map(l => el('p', '', l))]))])
      ]);
      case 'payout': return el('div', 'ev box', [el('h3', '', '民望结算'), el('div', 'pay', [].concat(...SEATS.map(i => [
        el('span', '', nameOf(i)), el('b', 'num ' + (d.net[i] > 0 ? 'up' : d.net[i] < 0 ? 'down' : ''), sg(d.net[i])),
        el('span', 'dim', d.items[i].map(x => `${x.label} ${sg(x.delta)}`).join('，') || '无变化')
      ]))), d.rested.length ? el('p', 'small dim', d.rested.map(nameOf).join('、') + ' 收回全部手牌。') : null]);
      default: return el('div', 'ev sys', e.text);
    }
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
      const t = cur.vis.tally;
      put(p, t ? [el('h3', '', `第 ${cur.vis.tallyRound} 回合声量`), ...bars(t), el('div', 'verdict ' + (t.outcome || ''), verdict(t.outcome))] : [el('p', 'dim', '你在旁听席。点任一代表，可以看手牌、纲领和言行记录，也可以接管席位。')]);
      return;
    }
    if (cur.waiting < 0) { put(p, [handNode(me, null)]); return; }
    if (cur.table.state.phase === 'debate') put(p, debateForm(me)); else put(p, lockForm(me));
    if (key) { const f = p.querySelector(`[data-k="${key}"]`); if (f) f.focus({ preventScroll: true }); }
  }
  function handNode(me, onPick) {
    const mood = cur.vis.mood, played = cur.vis.played[me], f = cur.form;
    return el('div', 'hand', CARD_ORDER.map(c => {
      const used = played.includes(c), vol = G.moodVolume(c, mood) || 0, up = vol > CARDS[c].vol || (c === 'please' && mood === '亢奋');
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
      handNode(me, null), stanceRow(f, ['for', 'against', 'undecided']),
      el('div', 'two', [el('label', '', [el('span', '', '语气'), tone]), el('label', '', [el('span', '', '再加一句'), sel])]),
      el('div', 'row act', [btn('发言', speak, 'primary', { 'data-k': 'go' }), btn('跳过', () => humanAct(() => cur.table.act({ type: 'speak', seat: me, stance: 'undecided', skipped: true })), '', { 'data-k': 'skip' }), autoBtn(me)])
    ];
  }
  function lockForm(me) {
    const f = cur.form || (cur.form = { card: null, stance: null, target: null });
    const kids = [el('h3', '', '秘密选一张牌'), handNode(me, c => { f.card = c; if (!CARDS[c].target) f.target = null; renderPanel(); })];
    const c = f.card ? CARDS[f.card] : null;
    if (c) {
      const v = G.moodVolume(f.card, cur.vis.mood);
      let pv = `当前声量 ${v}`;
      if (f.card === 'strong') pv += `，撞车后 ${RULES.clashVol}，被质询命中则为 0`;
      if (f.card === 'second') pv += '，被质询命中则为 0';
      if (f.card === 'please') pv += `，民望 +${cur.vis.mood === '亢奋' ? 2 : 1}`;
      kids.push(el('div', 'cardinfo', [el('b', '', c.name + '　'), c.desc, el('div', 'pv', pv)]));
      if (c.target) kids.push(el('div', 'row', SEATS.filter(i => i !== me).map(i => btn([nameOf(i)], () => { f.target = i; renderPanel(); }, '', { 'aria-pressed': String(f.target === i), 'data-k': 't-' + i, 'aria-label': '目标：' + nameOf(i) }))));
      if (f.card !== 'rest') {
        if (f.card === 'second') kids.push(el('p', 'small dim', '下面的立场只在对方打出附议或休会时生效。'));
        kids.push(stanceRow(f, ['for', 'against']));
      }
    }
    const ready = c && (f.card === 'rest' || f.stance) && (!c.target || f.target !== null);
    const hint = !c ? '先选牌' : c.target && f.target === null ? '再选目标' : f.card !== 'rest' && !f.stance ? '再选立场' : '锁定';
    kids.push(el('div', 'row act', [btn(hint, () => humanAct(() => cur.table.act({ type: 'lock', seat: me, card: f.card, stance: f.card === 'rest' ? null : f.stance, target: f.target })), 'primary', { disabled: !ready, 'data-k': 'go' }), autoBtn(me)]));
    return kids;
  }

  function renderControls() {
    const c = $('controls'), a = document.activeElement, key = a && c.contains(a) ? a.dataset.k : null;
    const me = mySeat(), noGod = me >= 0 && !cur.done;
    const sp = el('select', '', SPEEDS.map(s => new Option(s[1], s[0])), { 'aria-label': '速度', 'data-k': 'speed', on: ev => { cfg.speed = ev.target.value; save('settings', cfg); resume(); } });
    sp.value = cfg.speed;
    put(c, [
      btn(cur.paused ? '继续' : '暂停', () => { cur.paused = !cur.paused; if (cur.paused) clearTimer(); else resume(); renderControls(); }, '', { disabled: cur.done, 'data-k': 'pause' }),
      btn('单步', () => { cur.paused = true; if (cur.waiting < 0) tick(); if (cur) renderControls(); }, '', { disabled: cur.done || cur.waiting >= 0, 'data-k': 'step' }),
      sp,
      btn('重开', showRestart, '', { 'data-k': 'again' }),
      btn(cur.god ? '上帝' : '悬念', () => { cur.god = !cur.god; if (cur.god && !cur.done) cur.sawGod = true; rebuildStream(); renderAll(); }, '', { disabled: noGod, 'aria-pressed': String(cur.god), 'data-k': 'god', 'aria-label': `视角：${cur.god ? '上帝' : '悬念'}，点击切换`, title: noGod ? '参与对局时不能使用上帝视角，终局后开放' : '切换悬念／上帝视角' }),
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
  function confirmTake(i) {
    openDlg('接管席位', [el('p', '', '你已看过隐藏信息。仍要接管吗？接管后上帝视角会关闭，终局后重新开放。'), el('div', 'row', [btn('仍然接管', () => { closeDlg(); take(i); }, 'primary'), btn('算了', closeDlg)])]);
  }
  function take(i) {
    if (cur.done || cur.table.state.phase === 'over') return;
    const me = mySeat();
    if (me >= 0) cur.table.leaveSeat(me);
    cur.table.takeSeat(i, 'kk');
    afterSeatChange();
  }
  function leave(i) { if (cur.done || cur.table.state.phase === 'over') return; cur.table.leaveSeat(i); afterSeatChange(); }
  function afterSeatChange() {
    cur.god = false; cur.waiting = -1; cur.form = null; stick = true;
    cfg.seat = mySeat(); save('settings', cfg);
    rebuildStream(); renderAll();
    if (cur.paused) { if (mySeat() >= 0) { cur.paused = false; renderControls(); } }
    resume();
  }

  function showRestart() {
    const seed = cur.table.seed, seat = cfg.seat;
    openDlg('重开一局', [
      el('p', 'dim', `本局种子：${seed}`),
      btn('新的一局，设置不变', () => startGame(newSeed(), seat), 'primary'),
      btn('用同一种子再来', () => startGame(seed, seat)),
      btn('回到开局页', toSetup)
    ]);
  }
  function showRecords() {
    openDlg('记录', [
      el('h3', '', '本局出牌'), cur.vis.hist ? el('div', 'scroll', matrixTable(true)) : el('p', 'dim', '第一回合还没有结算。'),
      el('h3', '', '历史战绩'),
      el('p', '', `共完成 ${stats.games} 局。` + PARTIES.map((p, i) => `${p.name} ${stats.wins[i]} 胜`).join('，') + '。'),
      el('p', '', `kk 入座 ${stats.kkGames} 局，获胜 ${stats.kkWins} 局。`),
      el('p', 'small dim', `种子 ${cur.table.seed}，难度 ${DIFFICULTY[cur.table.difficulty].name}`),
      btn('怎么玩', showRules)
    ]);
  }
  function autoCheck(onChange) {
    return el('label', 'check', [el('input', '', null, { type: 'checkbox', checked: cfg.autoplay, on: ev => { cfg.autoplay = ev.target.checked; save('settings', cfg); if (onChange) onChange(); } }), '自动连播：全 AI 对局结束 8 秒后开新局']);
  }
  function showResult() {
    const r = cur.table.state.result, count = el('p', 'dim', '', { role: 'status' });
    const canAuto = mySeat() < 0;
    let left = 8;
    const run = () => {
      if (!cfg.autoplay || !canAuto || !$('dlg').open) { clearTimer(); count.textContent = ''; return; }
      if (left <= 0) { startGame(newSeed(), -1); return; }
      count.textContent = `${left} 秒后开始下一局`; left--;
      schedule(run, 1000);
    };
    openDlg('议会闭幕', [
      el('p', 'verdict', r.reason + '。'),
      el('div', 'scroll', el('table', '', [
        el('thead', '', el('tr', '', ['', '代表', '民望', '纲领分', '总分'].map(x => el('th', '', x)))),
        el('tbody', '', r.ranking.map((i, k) => el('tr', r.winners.includes(i) ? 'win' : '', [el('td', 'num', r.winners.includes(i) ? '胜' : String(k + 1)), el('td', '', `${nameOf(i)}（${PARTIES[i].party}）`), el('td', 'num', String(r.scores[i].prestige)), el('td', 'num', sg(r.scores[i].platform)), el('td', 'num', String(r.scores[i].total).replace('-', '−'))])))
      ])),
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
  function showRules() {
    const ul = a => el('ul', '', a.map(x => el('li', '', x)));
    openDlg('怎么玩', [
      el('p', '', '五个党派，十项提案。十回合后，民望加纲领分最高者获胜。每人开局 3 民望，手牌完全相同，出过的牌全部公开。'),
      el('h3', '', '一个回合'),
      el('ol', '', [
        '公布舆情和提案，并预告下一项提案。', '从首席起依次发言，可以说真话，也可以说假话。', '每人秘密选一张牌和立场。',
        '同时亮牌，声量高的一方获胜；相等则搁置，国策轨不变。', '获胜方中声量大于 0 的人各得 1 民望，唯一声量最高的人再得 1。'
      ].map(x => el('li', '', x))),
      el('p', '', '支持方胜：第一条轨 +2，第二条轨 −1。反对方胜：第二条轨 +1，第一条轨 −1。轨道范围 −3 到 +3。'),
      el('h3', '', '七张牌'), ul(CARD_ORDER.map(c => `${CARDS[c].name}（声量 ${CARDS[c].vol}）：${CARDS[c].desc}`)),
      el('p', '', '打出的牌留在桌上，打「休会」才能收回。'),
      el('h3', '', '舆情'), ul(Object.keys(MOODS).map(m => `${m}：${MOODS[m]}`)),
      el('h3', '', '党派纲领'), ul(PARTIES.map(p => `${p.name}（${p.party}）：` + p.coef.map((c, k) => (c ? `${TRACKS[k]} ×${String(c).replace('-', '−')}` : null)).filter(Boolean).join('，'))),
      el('p', '', '平分时先比纲领分，再比民望，仍相同则并列。')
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
    put($('setup'), [
      el('h1', '', '火星议会'),
      el('p', 'lead', '殖民地第一届议会开幕，五个党派要表决十项荒唐又要命的提案。所有人的手牌一模一样，赢的关键是猜中别人这回合不会出什么。'),
      el('fieldset', '', [el('legend', '', '你坐哪里'), el('div', 'pick', [
        radio(-1, [avatar(-1), el('span', '', [el('b', '', '我只观战'), el('span', 'small dim', '五位 AI 代表自己开完整场会，中途也能接管')])])
      ].concat(PARTIES.map((p, i) => radio(i, [avatar(i), el('span', '', [el('b', '', `${p.name}，${p.party}`), el('span', 'small dim', p.coef.map((c, k) => (c ? `${TRACKS[k]} ×${String(c).replace('-', '−')}` : null)).filter(Boolean).join('，'))])]))))]),
      el('div', 'opts', [el('label', '', [el('span', '', 'AI 难度'), diff]), el('label', '', [el('span', '', '速度'), speed]), el('label', '', [el('span', '', '随机种子'), seed])]),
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
  // 关闭结算窗时取消连播倒计时
  $('dlg').addEventListener('close', () => { if (cur && cur.done) clearTimer(); });

  renderSetup();
  NS.ui = { get current() { return cur; }, startGame };
})(window);
