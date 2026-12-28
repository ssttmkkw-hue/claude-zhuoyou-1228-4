/* 无头测试：node test/simulate.js [局数=200] [难度=normal] */
const fs = require('fs'), path = require('path'), assert = require('assert');
const ROOT = path.join(__dirname, '..');
['data', 'dialogue', 'game', 'ai'].forEach(f => require(`../js/${f}.js`));
const { data: D, game: G, ai: AI, dialogue: DLG } = globalThis.MarsCouncil;
const games = Number(process.argv[2]) || 200, difficulty = process.argv[3] || 'normal';
let checks = 0;
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); checks++; };
const ok = (a, m) => { assert.ok(a, m); checks++; };

/* ---------- 单元测试：结算 ---------- */
const P = (card, stance = null, target = null) => ({ card, stance, target });
const settle = (p, mood = '疲惫') => G.settle(p, mood, true);
let r = settle([P('strong', 'for'), P('strong', 'against'), P('data', 'against'), P('rest'), P('rest')]);
eq(r.vol, [2, 2, 3, 0, 0], '强硬撞车'); eq(r.delta, [0, 1, 2, 0, 0], '撞车无民望，两人休会无奖励');
r = settle([P('strong', 'for'), P('data', 'against'), P('joke', 'against'), P('please', 'for'), P('rest')]);
eq([r.forVol, r.againstVol, r.outcome], [8, 6, 'for'], '独自强硬'); eq(r.delta, [3, 0, 0, 2, 1], '独强硬/讨好/独自休会');
r = settle([P('second', 'against', 1), P('data', 'for'), P('second', 'against', 3), P('rest'), P('second', 'for', 0)]);
eq(r.stance, ['for', 'for', 'against', null, 'for'], '附议：正常目标、指向休会、指向附议（不连锁）');
eq(r.delta, [2, 2, 0, 1, 2], '附议获胜额外 1');
r = settle([P('query', 'for', 2), P('query', 'for', 2), P('strong', 'against'), P('query', 'against', 0), P('rest')]);
eq(r.vol, [2, 2, 0, 2, 0], '质询命中强硬'); eq(r.delta, [3, 3, -1, -1, 1], '多人命中同一人各失 1；落空失 1');
r = settle([P('query', 'against', 1), P('second', 'against', 2), P('data', 'for'), P('rest'), P('rest')]);
eq([r.vol[1], r.stance[1], r.delta[0], r.delta[1]], [0, 'for', 2, 0], '质询命中附议：声量 0、保留立场');
r = settle([P('data', 'for'), P('joke', 'against'), P('rest'), P('rest'), P('rest')]);
eq([r.outcome, r.delta], [null, [0, 0, 0, 0, 0]], '平局搁置');
r = settle([P('data', 'for'), P('joke', 'for'), P('rest'), P('rest'), P('please', 'against')], '亢奋');
eq(r.delta, [1, 1, 0, 0, 2], '并列最高不加分；亢奋讨好 +2');
eq([G.moodVolume('data', '焦虑'), G.moodVolume('joke', '愤怒'), G.moodVolume('data', '愤怒'), G.moodVolume('joke', '疲惫')], [5, 5, 3, 3], '舆情');
const p1 = D.PROPOSALS[0];
eq(G.tracksAfter([2, -3, 0, 0, 0], p1, 'for'), [3, -3, 0, 0, 0], '轨道截断'); eq(G.tracksAfter([0, 0, 0, 0, 0], p1, 'against'), [-1, 1, 0, 0, 0], '反对方效果');
{ // 民望下限：通过引擎结算，分项和等于实际变化
  let s = G.createGame({ seed: 'floor' });
  s = Object.assign({}, s, { prestige: [0, 3, 3, 3, 3], phase: 'lock', turn: null });
  s = [P('query', 'for', 1), P('data', 'against'), P('data', 'against'), P('joke', 'against'), P('rest')].reduce((a, x, i) => G.applyAction(a, Object.assign({ type: 'lock', seat: i }, x)), s);
  eq(s.prestige[0], 0, '民望下限'); eq(s.history[0].items[0].reduce((a, x) => a + x.delta, 0), 0, '下限分项'); eq(s.played[4], [], '休会收回手牌');
}
{ // 突发事件：每件都要真的改变结算
  const E = (p, ev, mood = '疲惫') => G.settle(p, mood, true, ev);
  const a = [P('strong', 'for'), P('data', 'against'), P('query', 'against', 3), P('please', 'for'), P('rest')];
  eq(E(a, 'mic').vol[0], 3, '麦克风故障'); eq(E(a, 'mic').delta[0] >= 1, true, '独自强硬民望照给');
  eq([E(a).delta[2], E(a, 'amnesty').delta[2]], [-1, 0], '质询豁免'); eq([E(a).delta[0], E(a, 'live').delta[0]], [3, 4], '全城直播');
  const b = [P('strong', 'for'), P('query', 'against', 0), P('second', 'for', 3), P('data', 'against'), P('rest')];
  eq([E(b).delta[0], E(b, 'purge').delta[0]], [0, -1], '廉政风暴'); eq([E(b).delta[2], E(b, 'coalition').delta[2]], [2, 3], '联合倡议');
  eq([G.tracksAfter([0, 0, 0, 0, 0], p1, 'for', 'grant'), G.tracksAfter([0, 0, 0, 0, 0], p1, 'against', 'grant')], [[3, -1, 0, 0, 0], [-1, 2, 0, 0, 0]], '特别拨款');
  const s = G.createGame({ seed: 'ev' }), n = s.events.filter(Boolean);
  eq(s.events.map((e, i) => (e ? i + 1 : 0)).filter(Boolean), D.RULES.eventRounds, '事件回合'); eq(new Set(n).size, n.length, '事件不重复'); ok(n.every(e => D.EVENTS[e]));
  ok(G.createGame({ seed: 'ev', options: { events: false } }).events.every(e => !e), '可关闭事件');
}
{ // 军令状
  const V = (...a) => Object.assign(P(...a), { pledge: true });
  let d = settle([V('strong', 'for'), P('data', 'against'), P('please', 'for'), P('rest'), P('rest')]).delta;
  eq(d[0], 3 + D.RULES.vowWin, '兑现');
  d = settle([V('data', 'for'), P('data', 'for'), P('please', 'against'), P('rest'), P('rest')]).delta; eq(d[0], 1 - D.RULES.vowLoss, '同边声量并列则落空');
  d = settle([V('data', 'for'), P('joke', 'against'), P('rest'), P('rest'), P('rest')]).delta; eq(d[0], -D.RULES.vowLoss, '搁置则落空');
  d = settle([V('strong', 'for'), P('query', 'for', 0), P('rest'), P('rest'), P('rest')]).delta; eq(d[0], 1 - 1 - D.RULES.vowLoss, '被质询则落空');
  const base = Object.assign({}, G.createGame({ seed: 'vow' }), { phase: 'lock', turn: null }), vow = { type: 'lock', seat: 0, card: 'data', stance: 'for', pledge: true };
  let s = G.applyAction(base, vow); eq(s.locks[0].pledge, true); eq(G.viewFor(s, 1).pledged, [0, 0, 0, 0, 0], '亮牌前不公开'); ok(!JSON.stringify(G.viewFor(s, 1)).includes('军令状'), '日志不泄密');
  s = [1, 2, 3, 4].reduce((a, i) => G.applyAction(a, Object.assign({ type: 'lock', seat: i }, P('rest'))), s); eq(s.pledged, [1, 0, 0, 0, 0]); eq(base.pledged, [0, 0, 0, 0, 0], '不修改旧状态');
  assert.throws(() => G.applyAction(Object.assign({}, base, { pledged: [2, 0, 0, 0, 0] }), vow), /一次/);
  assert.throws(() => G.applyAction(Object.assign({}, base, { prestige: [1, 3, 3, 3, 3] }), vow), /民望/);
  assert.throws(() => G.applyAction(Object.assign({}, base, { options: { pledges: false } }), vow), /军令状/);
  assert.throws(() => G.applyAction(base, { type: 'lock', seat: 0, card: 'rest', pledge: true }), /休会/);
  ok(G.legalActions(base, 0).some(a => a.pledge) && !G.legalActions(Object.assign({}, base, { options: { pledges: false } }), 0).some(a => a.pledge), '合法行动含军令状');
}
{ // 非法行动
  const s = G.createGame({ seed: 'bad' }), t = s.turn;
  const before = JSON.stringify(s);
  assert.throws(() => G.applyAction(s, { type: 'speak', seat: (t + 1) % 5, stance: 'for' }), /轮到/);
  assert.throws(() => G.applyAction(s, { type: 'lock', seat: t, card: 'data', stance: 'for' }), /锁定/);
  G.applyAction(s, { type: 'speak', seat: t, stance: 'for' });
  eq(JSON.stringify(s), before, '不修改旧状态');
  eq(G.legalActions(s, (t + 1) % 5), [], '不轮到则为空');
}

/* ---------- 语料 ---------- */
ok(DLG.count() >= 250, '语料不少于 250');
eq(D.PROPOSALS.length, 20); D.PROPOSALS.forEach(p => ok(p.sup.length === 2 && p.opp.length === 2 && p.x !== p.y));
Object.keys(DLG.CORPUS).forEach(k => { const n = k.split('|').length; ok(DLG.CORPUS[k].length >= [0, 6, 4, 2][n], '语料条数 ' + k); });

/* ---------- 发言与事实一致 ---------- */
const inv = o => Object.keys(o).reduce((a, k) => (a[o[k]] = k, a), {});
const idByName = inv(Object.fromEntries(D.CARD_ORDER.map(c => [c, D.CARDS[c].name])));
function checkTable(t) {
  const s = t.state, res = G.isOver(s);
  ok(res && res.winners.length >= 1, '有胜负'); eq(s.history.length, 10, '10 回合');
  const best = Math.max(...res.scores.map(x => x.total)); res.scores.forEach((x, i) => { const hit = s.secrets && D.secretHit(s.secrets[i], s.tracks); eq(x.secret, hit ? D.RULES.secretPoints : 0, '密令计分'); eq(x.total, x.prestige + x.platform + x.secret, '总分构成'); }); ok(res.winners.every(i => res.scores[i].total === best));
  for (let i = 0; i < 5; i++) { const r = s.history.filter(h => h.plays[i].pledge).map(h => h.round); ok(r.length <= 1, '军令状每局一次'); eq(s.pledged[i], r[0] || 0, '军令状记录'); }
  const tp = AI.turningPoint(s); ok(tp.round >= 1 && tp.round <= 10 && res.winners.includes(tp.seat) && tp.to >= tp.from, '转折点');
  let pr = [3, 3, 3, 3, 3];
  s.history.forEach(h => {
    h.items.forEach((it, i) => eq(it.reduce((a, x) => a + x.delta, 0), h.prestige[i] - pr[i], '分项之和'));
    pr = h.prestige; ok(pr.every(v => v >= 0) && h.tracks.every(v => Math.abs(v) <= 3));
  });
  const played = [[], [], [], [], []]; // 宣称的牌必须在手
  s.history.forEach((h, n) => {
    h.speeches.forEach((sp, i) => {
      ok(!sp.claim || !played[i].includes(sp.claim), '宣称已用掉的牌');
      const line = s.log.find(e => e.round === h.round && e.seat === i && e.data.type === 'speak').text, prev = s.history[n - 1], x = sp.target;
      if (sp.intent === 'callout') { ok(prev.speeches[x].stance !== prev.stance[x] && line.includes(G.STANCE[prev.speeches[x].stance]) && line.includes(G.STANCE[prev.stance[x]]), '识破属实'); }
      if (sp.intent === 'calloutCard') { const c = prev.speeches[x].claim; ok(c && c !== prev.plays[x].card, '宣称不符属实'); }
      if (sp.intent === 'leader') {
        const t = AI.totals(prev.prestige, prev.tracks), o = t.slice().sort((a, b) => b - a);
        ok(t[x] === o[0] && o[0] - o[1] >= 2 && (!/\d/.test(line) || line.includes(o[0] - o[1] + '分')), '领先属实：' + line);
      }
      if (sp.intent === 'suspect') ok(s.secrets && h.round >= 4 && D.SECRETS[x].some(y => line.includes(D.secretWish(y))), '猜密令只猜可能的四条：' + line);
      if (sp.intent === 'remind') ok(line.includes(DLG.NUM[7 - played[x].length] + '张'), '张数属实：' + line);
    });
    h.plays.forEach((p, i) => { ok(!played[i].includes(p.card), '重复出牌'); if (p.card === 'rest') played[i] = []; else played[i].push(p.card); });
  });
  const aw = G.awards(s); ok(aw.length >= 1 || res.winners.length > 1, '有奖项'); aw.forEach(a => ok(a.seats.length && a.seats.length <= 2 && a.text && !/undefined|NaN/.test(a.text), '奖项内容'));
  let last = '';
  s.log.filter(e => e.kind === 'say').forEach(e => {
    ok(!/[{}]|undefined|NaN/.test(e.text), '未替换槽位：' + e.text); ok(e.text !== last, '连续重复：' + e.text); last = e.text;
    if (!e.data.skipped) ok(e.text.length >= 6 && e.text.length <= 45, `长度 ${e.text.length}：` + e.text);
  });
}
function run(opts, human) {
  const t = AI.createTable(opts); let steps = 0;
  for (;;) { const x = t.next(); if (x === 'over') break; if (x === 'human') human(t, t.waitingSeat()); ok(++steps < 400, '步数上限'); }
  return t;
}

/* ---------- 批量全 AI 对局 ---------- */
const use = {}, wins = [0, 0, 0, 0, 0]; let shelved = 0, slow = 0;
const t0 = Date.now();
for (let g = 0; g < games; g++) {
  const t = run({ seed: 'sim' + g, difficulty }); checkTable(t);
  const w = t.state.result.winners; w.forEach(i => { wins[i] += 1 / w.length; });
  t.state.history.forEach(h => { if (!h.outcome) shelved++; h.plays.forEach(p => { use[p.card] = (use[p.card] || 0) + 1; }); });
}
const pct = v => (v * 100).toFixed(1) + '%';

/* ---------- 复现、公平性、真人座位、接管离席 ---------- */
for (const d of ['easy', 'normal', 'hard']) eq(JSON.stringify(run({ seed: 'same', difficulty: d }).state), JSON.stringify(run({ seed: 'same', difficulty: d }).state), '同种子复现');
{
  let t = AI.createTable({ seed: 'fair' }), n = 0;
  while (t.next() !== 'over' && n < 60) {
    n++;
    const s = t.state; if (s.phase !== 'lock' && s.phase !== 'debate') continue;
    for (let me = 0; me < 5; me++) {
      if (s.phase === 'debate' ? s.turn !== me : s.locks[me]) continue;
      const x = JSON.parse(JSON.stringify(s)); // 只改 me 无权看到的信息
      x.rngState ^= 12345; x.seed = 'other'; x.events = x.events.map((v, i) => (i > s.round ? null : v)); x.deck = x.deck.map((v, i) => (i > s.round ? 21 - v : v));
      x.secrets = x.secrets.map((v, i) => (i === me ? v : D.SECRETS[i].find(y => y !== v))); // 别人的密令换掉也不该有影响
      x.locks = x.locks.map(l => (l ? P('rest') : l));
      x.log = x.log.filter(e => e.visibleTo === 'all' || e.visibleTo.includes(me));
      eq(JSON.stringify(G.viewFor(x, me)), JSON.stringify(G.viewFor(s, me)), 'viewFor 不泄密');
      const go = st => { const m = AI.createMemory(me); m.difficulty = 'hard'; return AI.decide(G.viewFor(st, me), m, D.PERSONAS[D.PARTIES[me].id], G.makeRng('f')); };
      eq(go(x), go(s), 'AI 决策不受隐藏信息影响');
    }
  }
}
for (let seat = 0; seat < 5; seat++) for (let k = 0; k < 4; k++) { // 真人随机合法行动
  const rng = G.makeRng(`h${seat}${k}`), pick = a => a[Math.floor(rng() * a.length)];
  const seats = [0, 1, 2, 3, 4].map(i => (i === seat ? { name: 'kk', human: true } : {}));
  const t = run({ seed: `human${seat}${k}`, seats }, (tb, me) => {
    eq(me, seat); const a = pick(G.legalActions(tb.state, me));
    if (rng() < 0.2) tb.auto(me);
    else if (a.type === 'speak') { const c = pick(a.claims); tb.say(me, { stance: pick(a.stances), claim: c, target: null, intent: c ? (c === 'strong' ? 'bluff' : c === 'rest' ? 'claimRest' : 'claim') : 'stance' }, pick([null, 'gu', 'le'])); } else tb.act(a);
  });
  checkTable(t);
}
for (let g = 0; g < 20; g++) { // 中途随机接管与离席
  const rng = G.makeRng('sw' + g), t = AI.createTable({ seed: 'sw' + g }); let n = 0;
  for (;;) {
    const x = t.next(); if (x === 'over') break; ok(++n < 600);
    if (x === 'human') t.auto(t.waitingSeat());
    if (rng() < 0.1 && !G.isOver(t.state)) { const h = t.state.seats.findIndex(s => s.human); if (h >= 0) t.leaveSeat(h); else t.takeSeat(Math.floor(rng() * 5)); }
  }
  checkTable(t);
}

/* ---------- 续局：任意时刻存下流水，重放后状态与后续走向完全一致 ---------- */
for (let g = 0; g < 12; g++) {
  const rng = G.makeRng('rp' + g), opt = { seed: 'rp' + g, difficulty: ['easy', 'normal', 'hard'][g % 3], events: g % 4 !== 0, secrets: g % 5 !== 0, pledges: g % 4 !== 1 }, t = AI.createTable(opt);
  const stop = 10 + Math.floor(rng() * 100); let n = 0, t2 = null;
  const step = tb => { const x = tb.next(); if (x === 'human') tb.auto(tb.waitingSeat()); return x; };
  while (step(t) !== 'over') {
    n++;
    if (n < stop && rng() < 0.1 && !G.isOver(t.state)) { const h = t.state.seats.findIndex(s => s.human); if (h >= 0) t.leaveSeat(h); else t.takeSeat(Math.floor(rng() * 5), 'kk'); }
    if (n === stop) { t2 = AI.createTable(opt); t2.replay(JSON.parse(JSON.stringify(t.ops))); eq(JSON.stringify(t2.state), JSON.stringify(t.state), '重放一致'); }
  }
  if (t2) { while (step(t2) !== 'over'); eq(JSON.stringify(t2.state), JSON.stringify(t.state), '续局走向一致'); }
}
/* ---------- 参谋：不改变对局 ---------- */
{
  const seats = [{ name: 'kk', human: true }, {}, {}, {}, {}], go = ask => run({ seed: 'adv', seats }, (tb, me) => {
    if (ask) { const a = tb.advise(me); eq(a.reads.length, 4); eq(a, tb.advise(me), '同一局面建议稳定'); ok(a.top.length >= 1 && a.top.every(x => G.handOf(tb.state.played[me]).includes(x.play.card)), '建议合法'); }
    tb.auto(me);
  });
  eq(JSON.stringify(go(true).state), JSON.stringify(go(false).state), '问参谋不影响对局');
}

/* ---------- 密令、推断、事后看 ---------- */
{
  D.SECRETS.forEach((a, i) => { eq(a.length, 4, '四种可能'); ok(a.every(x => D.PARTIES[i].coef[x.track] === 0), '密令避开自己的纲领'); });
  eq([D.secretHit({ track: 1, high: true }, [0, 2, 0, 0, 0]), D.secretHit({ track: 1, high: true }, [0, 1, 0, 0, 0]), D.secretHit({ track: 1, high: false }, [0, -1, 0, 0, 0]), D.secretHit({ track: 1, high: false }, [0, 0, 0, 0, 0])], [true, false, true, false], '密令判定');
  const a = G.createGame({ seed: 'sec' }), b = G.createGame({ seed: 'sec', options: { secrets: false } });
  eq([a.deck, a.events, a.mood], [b.deck, b.events, b.mood], '开关密令不改变议程'); eq(b.secrets, null);
  eq(G.viewFor(a, 2).mySecret, a.secrets[2]); eq(G.viewFor(a, 2).secrets, null, '看不到别人的密令'); eq([G.viewFor(a, -1).secrets, G.viewFor(a, -1).mySecret], [null, undefined], '旁听看不到密令');
  for (let v = -3; v <= 3; v++) { const o = AI.outlook(0, v); eq([o.mean, o.high, o.low], [v, v >= 2 ? 1 : 0, v <= -1 ? 1 : 0], '终局展望边界'); const m = AI.outlook(9, v); ok(m.mean > -3 && m.mean < 3 && m.high > 0 && m.low > 0); }
  let p = 0, n = 0;
  for (let g = 0; g < 40; g++) {
    const s = run({ seed: 'inf' + g, silent: true }).state, post = AI.readSecrets(s.history);
    post.forEach((w, i) => { ok(Math.abs(w.reduce((x, y) => x + y, 0) - 1) < 1e-9, '概率和为 1'); p += w[D.SECRETS[i].indexOf(s.secrets[i])]; n++; });
    const o = AI.winOdds(s.prestige, s.tracks, 0, s.history); ok(Math.abs(o.reduce((x, y) => x + y, 0) - 1) < 1e-9 && o.every(x => x >= 0));
    for (let r = 1; r <= 10; r++) for (let i = 0; i < 5; i++) {
      const h = G.hindsight(s, r, i), rec = s.history[r - 1];
      eq(h.actual, rec.net[i] + G.platformOf(i, rec.tracks) - G.platformOf(i, rec.tracksBefore), '事后看：实际得分'); ok(h.gain >= 0 && (h.gain > 0) === (h.play !== rec.plays[i]));
    }
  }
  ok(p / n > 0.33, '密令推断应明显好于瞎猜的 25%：' + p / n); console.log(`密令推断：给真实密令的平均概率 ${(p / n * 100).toFixed(1)}%（瞎猜 25%）`);
  checkTable(run({ seed: 'nosec', secrets: false })); checkTable(run({ seed: 'plain', secrets: false, events: false }));
  const np = run({ seed: 'novow', pledges: false }); checkTable(np); eq(np.state.pledged, [0, 0, 0, 0, 0], '可关闭军令状');
}

/* ---------- 识别对手：对手是新手时，应更倾向判断为「凭直觉」 ---------- */
{
  const guess = lv => { let v = 0, n = 0; for (let g = 0; g < 12; g++) { const t = run({ seed: 'kd' + g, silent: true, levels: ['hard', lv, lv, lv, lv] }); t.minds[0].memory.kind.slice(1).forEach(k => { ok(Math.abs(k.reduce((a, b) => a + b, 0) - 1) < 1e-9, '概率和为 1'); v += k[0]; n++; }); } return v / n; };
  const e = guess('easy'), h = guess('hard'); ok(e > h + 0.1, `应能分辨新手与高手：${e} ${h}`); console.log(`判断对手凭直觉出牌的概率：真新手 ${pct(e)}，真高手 ${pct(h)}`);
}

/* ---------- 高手对新手 ---------- */
let hw = 0; const hn = Math.max(20, Math.min(400, games));
for (let g = 0; g < hn; g++) { const t = run({ seed: 'lv' + g, silent: true, levels: [0, 1, 2, 3, 4].map(i => (i === g % 5 ? 'hard' : 'easy')) }); const w = t.state.result.winners; if (w.includes(g % 5)) hw += 1 / w.length; }

/* ---------- 源码禁用项 ---------- */
['index.html', 'style.css', 'js/data.js', 'js/dialogue.js', 'js/game.js', 'js/ai.js', 'js/ui.js'].forEach(f => {
  const s = fs.readFileSync(path.join(ROOT, f), 'utf8');
  ok(!/fetch\(|XMLHttpRequest|WebSocket|https?:|innerHTML|type="module"/.test(s), '禁用项 ' + f);
});

console.log(`全部通过：${checks} 项断言，${games} 局（${DIFF()}），${Date.now() - t0} 毫秒，语料 ${DLG.count()} 条`);
function DIFF() { return D.DIFFICULTY[difficulty].name; }
const tot = games * 50;
console.log('出牌占比', D.CARD_ORDER.map(c => `${D.CARDS[c].short} ${pct((use[c] || 0) / tot)}`).join('，'));
console.log('座位胜率', wins.map((w, i) => `${D.PARTIES[i].name} ${pct(w / games)}`).join('，'));
console.log(`搁置率 ${pct(shelved / games / 10)}；一名高手对四名新手胜率 ${pct(hw / hn)}（${hn} 局）`);
