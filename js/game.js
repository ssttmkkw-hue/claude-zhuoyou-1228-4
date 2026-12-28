/* 火星议会 · 规则引擎（不碰 DOM、不碰 AI） */
(function (root) {
  const NS = root.MarsCouncil = root.MarsCouncil || {};
  const { TRACKS, PARTIES, CARDS, CARD_ORDER, RULES, MOOD_ORDER, EVENTS, PROPOSALS, SECRETS, secretHit, secretText } = NS.data;
  const N = 5, SEAT_IDS = [0, 1, 2, 3, 4];
  const STANCE = { for: '支持', against: '反对', undecided: '未定' };

  /* ---------- 随机 ---------- */
  function hashSeed(seed) {
    const s = String(seed);
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function mulberry(a) { // 返回 [数值, 新状态]
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return [((t ^ (t >>> 14)) >>> 0) / 4294967296, a];
  }
  function makeRng(seed) {
    let a = hashSeed(seed);
    return function () { const r = mulberry(a); a = r[1]; return r[0]; };
  }
  function roll(s) { const r = mulberry(s.rngState); s.rngState = r[1]; return r[0]; }

  /* ---------- 小工具 ---------- */
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const sign = v => (v > 0 ? '+' + v : v < 0 ? '−' + (-v) : '0');
  function handOf(playedPile) { return CARD_ORDER.filter(c => !playedPile.includes(c)); }
  function platformOf(seat, tracks) {
    let t = 0;
    for (let k = 0; k < N; k++) t += PARTIES[seat].coef[k] * tracks[k];
    return t;
  }
  // 结果对提案两条轨的影响：[第一条, 第二条]
  function trackShift(outcome, event) {
    const extra = event === 'grant' ? 1 : 0;
    return outcome === 'for' ? [2 + extra, -1] : outcome === 'against' ? [-1, 1 + extra] : [0, 0];
  }
  function tracksAfter(tracks, proposal, outcome, event) {
    const t = tracks.slice(), d = trackShift(outcome, event);
    t[proposal.x] += d[0]; t[proposal.y] += d[1];
    return t.map(v => clamp(v, RULES.trackMin, RULES.trackMax));
  }
  function moodVolume(card, mood, event) { // 单张牌在当前舆情与事件下的声量（不含撞车）
    let v = CARDS[card].vol;
    if (card === 'strong' && event === 'mic') v = 3;
    if ((card === 'data' && mood === '焦虑') || (card === 'joke' && mood === '愤怒')) v += RULES.moodBonus;
    return v;
  }

  /*
   * 单回合结算（纯函数）。plays[i] = {card, stance, target}
   * detail 为真时附带逐项明细；AI 推演用 detail=false 走同一套规则。
   * delta 是未截断的民望变化。
   */
  function settle(plays, mood, detail, event) {
    const vol = [0, 0, 0, 0, 0], delta = [0, 0, 0, 0, 0], stance = [null, null, null, null, null];
    const items = detail ? [[], [], [], [], []] : null;
    const add = (i, d, label) => { delta[i] += d; if (items) items[i].push({ label, delta: d }); };
    let strong = 0, rest = 0;
    for (let i = 0; i < N; i++) {
      if (plays[i].card === 'strong') strong++;
      else if (plays[i].card === 'rest') rest++;
    }
    // 1 撞车与舆情
    for (let i = 0; i < N; i++) {
      const c = plays[i].card;
      vol[i] = c === 'strong' && strong > 1 ? RULES.clashVol : moodVolume(c, mood, event);
      if (c === 'strong' && strong === 1) add(i, 1, '独自强硬');
    }
    const baseVol = detail ? vol.slice() : null;
    // 2 附议立场：只看目标原始牌面，不连锁
    for (let i = 0; i < N; i++) {
      const p = plays[i];
      if (p.card === 'rest') continue;
      stance[i] = p.stance;
      if (p.card === 'second') {
        const t = plays[p.target];
        if (t.card !== 'second' && t.card !== 'rest') stance[i] = t.stance;
      }
    }
    // 3 质询同时生效
    const queries = detail ? [] : null;
    for (let i = 0; i < N; i++) {
      const p = plays[i];
      if (p.card !== 'query') continue;
      const tc = plays[p.target].card;
      const hit = tc === 'strong' || tc === 'second';
      if (hit) {
        vol[p.target] = 0;
        add(p.target, RULES.queriedLoss * (event === 'purge' ? 2 : 1), '被质询命中');
        add(i, RULES.queryHit, '质询命中');
      } else if (event !== 'amnesty') add(i, RULES.queryMiss, '质询落空');
      if (queries) queries.push({ from: i, to: p.target, hit });
    }
    // 4 比较声量
    let f = 0, a = 0;
    for (let i = 0; i < N; i++) { if (stance[i] === 'for') f += vol[i]; else if (stance[i] === 'against') a += vol[i]; }
    const outcome = f > a ? 'for' : a > f ? 'against' : null;
    // 5 获胜方民望
    let top = -1;
    if (outcome) {
      let max = 0, cnt = 0;
      for (let i = 0; i < N; i++) {
        if (stance[i] !== outcome || vol[i] <= 0) continue;
        add(i, event === 'live' ? 2 : 1, '站在获胜方');
        if (vol[i] > max) { max = vol[i]; cnt = 1; top = i; } else if (vol[i] === max) cnt++;
      }
      if (cnt === 1) add(top, 1, '唯一最高声量'); else top = -1;
    }
    // 军令状：成为获胜方里唯一声量最高的人才算兑现
    for (let i = 0; i < N; i++) if (plays[i].pledge) { if (top === i) add(i, RULES.vowWin, '军令状兑现'); else add(i, -RULES.vowLoss, '军令状落空'); }
    // 6 其他民望
    for (let i = 0; i < N; i++) {
      const c = plays[i].card;
      if (c === 'please') add(i, mood === '亢奋' ? 2 : 1, '讨好民众');
      else if (c === 'second' && outcome && stance[i] === outcome) add(i, RULES.secondBonus * (event === 'coalition' ? 2 : 1), '附议获胜');
      else if (c === 'rest' && rest === 1) add(i, 1, '独自休会');
    }
    return { vol, stance, forVol: f, againstVol: a, outcome, delta, strong, rest, top, baseVol, items, queries };
  }

  /* ---------- 日志 ---------- */
  function push(s, kind, seat, text, data, visibleTo) {
    s.log.push({ id: s.log.length + 1, round: s.round, phase: s.phase, seat, kind, text, data: data || {}, visibleTo: visibleTo || 'all' });
  }
  const nm = (s, i) => s.seats[i].name;

  function startRound(s) {
    s.round += 1;
    s.phase = 'debate';
    s.chair = (s.round - 1 + s.firstChair) % N;
    s.turn = s.chair;
    s.mood = MOOD_ORDER[Math.floor(roll(s) * MOOD_ORDER.length)];
    s.speeches = [null, null, null, null, null];
    s.locks = [null, null, null, null, null];
    const p = PROPOSALS[s.deck[s.round - 1] - 1];
    const nextId = s.deck[s.round] || null;
    s.event = s.events[s.round - 1];
    push(s, 'system', -1,
      `第 ${s.round} 回合。舆情：${s.mood}。提案：${p.title}。首席：${nm(s, s.chair)}。` + (s.event ? `突发事件：${EVENTS[s.event].name}，${EVENTS[s.event].desc}` : ''),
      { type: 'agenda', round: s.round, mood: s.mood, event: s.event, proposal: p.id, next: nextId, nextEvent: s.events[s.round] || null, chair: s.chair });
  }

  function createGame(opts) {
    opts = opts || {};
    const seed = opts.seed === undefined || opts.seed === null || opts.seed === '' ? 'mars' : opts.seed;
    const seats = [];
    for (let i = 0; i < N; i++) {
      const g = (opts.seats && opts.seats[i]) || {};
      seats.push({
        name: g.name || PARTIES[i].name,
        persona: g.human ? null : (g.persona === undefined ? PARTIES[i].id : g.persona),
        human: !!g.human
      });
    }
    const s = {
      seed: String(seed), rngState: hashSeed('engine:' + seed), seats, options: Object.assign({}, opts.options),
      round: 0, phase: 'debate', turn: 0, chair: 0, firstChair: 0, mood: null, event: null, events: [], deck: [],
      tracks: [0, 0, 0, 0, 0], prestige: new Array(N).fill(RULES.startPrestige),
      played: [[], [], [], [], []], speeches: [], locks: [], history: [], log: [], result: null, secrets: null,
      pledged: [0, 0, 0, 0, 0] // 各席在第几回合立过军令状，0 为还没用
    };
    if (s.options.secrets !== false) { // 独立随机流：开关密令不改变议程
      const sr = makeRng('secret:' + seed);
      s.secrets = SECRETS.map(a => a[Math.floor(sr() * a.length)]);
    }
    const ids = PROPOSALS.map(p => p.id);
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(roll(s) * (i + 1));
      const t = ids[i]; ids[i] = ids[j]; ids[j] = t;
    }
    s.deck = ids.slice(0, RULES.rounds);
    s.firstChair = Math.floor(roll(s) * N);
    s.events = new Array(RULES.rounds).fill(null);
    if (s.options.events !== false) { // 每局抽四个不重复的事件
      const pool = Object.keys(EVENTS);
      RULES.eventRounds.forEach(r => { s.events[r - 1] = pool.splice(Math.floor(roll(s) * pool.length), 1)[0]; });
    }
    push(s, 'system', -1, '火星殖民地第一届议会开幕。五个党派，十项提案，请各位保管好自己的嗓门。', { type: 'open' });
    startRound(s);
    return s;
  }

  /* ---------- 合法行动 ---------- */
  // 军令状每局一次，要押得起；s 可以是状态，也可以是视图
  const canPledge = (s, seat) => !!s.pledged && s.usePledge !== false && !(s.options && s.options.pledges === false) && !s.pledged[seat] && s.prestige[seat] >= RULES.vowLoss;
  function legalActions(s, seat) {
    if (s.phase === 'review') return seat === -1 ? [{ type: 'next' }] : [];
    if (!(seat >= 0 && seat < N)) return [];
    const others = [0, 1, 2, 3, 4].filter(i => i !== seat);
    if (s.phase === 'debate') {
      if (s.turn !== seat) return [];
      return [{ type: 'speak', seat, stances: ['for', 'against', 'undecided'], claims: [null].concat(handOf(s.played[seat])), targets: [null].concat(others) }];
    }
    if (s.phase === 'lock') {
      if (s.locks[seat]) return [];
      const out = [], add = a => { out.push(a); if (canPledge(s, seat)) out.push(Object.assign({ pledge: true }, a)); };
      for (const card of handOf(s.played[seat])) {
        if (card === 'rest') { out.push({ type: 'lock', seat, card, stance: null, target: null }); continue; }
        for (const stance of ['for', 'against']) {
          if (CARDS[card].target) for (const target of others) add({ type: 'lock', seat, card, stance, target });
          else add({ type: 'lock', seat, card, stance, target: null });
        }
      }
      return out;
    }
    return [];
  }

  /* ---------- 行动 ---------- */
  function copy(s) {
    return Object.assign({}, s, {
      seats: s.seats.map(x => Object.assign({}, x)), tracks: s.tracks.slice(), prestige: s.prestige.slice(),
      played: s.played.map(p => p.slice()), speeches: s.speeches.slice(), locks: s.locks.slice(),
      history: s.history.slice(), log: s.log.slice(), pledged: s.pledged.slice()
    });
  }
  function need(ok, msg) { if (!ok) throw new Error(msg); }
  const isSeat = v => Number.isInteger(v) && v >= 0 && v < N;
  const cleanText = t => String(t === undefined || t === null ? '' : t).slice(0, 80);

  function applyAction(state, a) {
    need(a && typeof a === 'object', '行动格式不正确');
    if (a.type === 'seat') { // 接管 / 离席
      need(isSeat(a.seat), '没有这个座位');
      const s = copy(state);
      s.seats[a.seat] = {
        name: cleanText(a.name) || PARTIES[a.seat].name,
        persona: a.human ? null : PARTIES[a.seat].id, human: !!a.human
      };
      push(s, 'system', a.seat, a.human ? `${nm(s, a.seat)} 接管了${PARTIES[a.seat].party}的席位。` : `${PARTIES[a.seat].party}的席位交还给 ${nm(s, a.seat)}。`, { type: 'seat' });
      return s;
    }
    need(state.phase !== 'over', '本局已经结束');
    if (a.type === 'chatter') { // 插话与点评，不影响规则
      need(state.phase === 'debate' || state.phase === 'review', '现在不能插话');
      need(a.seat === -1 || isSeat(a.seat), '没有这个座位');
      const s = copy(state);
      push(s, 'say', a.seat, cleanText(a.text), { type: 'chatter' });
      return s;
    }
    if (a.type === 'next') {
      need(state.phase === 'review', '本回合还没有结算');
      const s = copy(state);
      if (s.round >= RULES.rounds) finish(s); else startRound(s);
      return s;
    }
    need(isSeat(a.seat), '没有这个座位');
    const hand = handOf(state.played[a.seat]);
    if (a.type === 'speak') {
      need(state.phase === 'debate', '现在不是辩论阶段');
      need(state.turn === a.seat, '还没有轮到这位代表发言');
      need(a.stance === 'for' || a.stance === 'against' || a.stance === 'undecided', '请选择支持、反对或未定');
      const claim = a.claim || null;
      need(!claim || hand.includes(claim), '不能宣称打出已经用掉的牌');
      const target = a.target === undefined ? null : a.target;
      need(target === null || (isSeat(target) && target !== a.seat), '喊话对象无效');
      const s = copy(state);
      const sp = { stance: a.stance, claim, target, intent: a.intent || null, skipped: !!a.skipped };
      s.speeches[a.seat] = sp;
      push(s, 'say', a.seat, cleanText(a.text) || (sp.skipped ? '（跳过发言）' : `这票我${STANCE[a.stance]}。`), Object.assign({ type: 'speak' }, sp));
      const nx = (a.seat + 1) % N;
      if (nx === s.chair) {
        s.phase = 'lock'; s.turn = null;
        push(s, 'system', -1, '辩论结束，请各位锁定手牌。', { type: 'lockstart' });
      } else s.turn = nx;
      return s;
    }
    if (a.type === 'lock') {
      need(state.phase === 'lock', '现在不是锁定阶段');
      need(!state.locks[a.seat], '已经锁定，不能更改');
      need(CARDS[a.card], '没有这张牌');
      need(hand.includes(a.card), `「${CARDS[a.card].name}」已经打出，休会后才能收回`);
      const isRest = a.card === 'rest';
      need(isRest || a.stance === 'for' || a.stance === 'against', '请选择支持或反对');
      need(!CARDS[a.card].target || (isSeat(a.target) && a.target !== a.seat), '请指定另一位代表');
      need(!a.pledge || (!isRest && canPledge(state, a.seat)), isRest ? '休会时不能立军令状' : `军令状每局只能立一次，且至少要有 ${RULES.vowLoss} 民望`);
      const s = copy(state);
      const pl = { card: a.card, stance: isRest ? null : a.stance, target: CARDS[a.card].target ? a.target : null };
      if (a.pledge) pl.pledge = true;
      s.locks[a.seat] = pl;
      push(s, 'action', a.seat, `${nm(s, a.seat)} 已锁定。`, { type: 'locked' });
      push(s, 'action', a.seat, `${nm(s, a.seat)} 锁定：${playText(s, pl)}`, { type: 'lockdetail', byHuman: state.seats[a.seat].human }, [a.seat]);
      if (s.locks.every(Boolean)) resolve(s);
      return s;
    }
    throw new Error('未知的行动');
  }

  function playText(s, pl) {
    let t = `「${CARDS[pl.card].name}」`;
    if (pl.target !== null) t += `→${nm(s, pl.target)}`;
    if (pl.stance) t += `（${STANCE[pl.stance]}${pl.pledge ? '，军令状' : ''}）`;
    return t;
  }

  function resolve(s) {
    const plays = s.locks, p = PROPOSALS[s.deck[s.round - 1] - 1];
    s.phase = 'review'; s.turn = null;
    const r = settle(plays, s.mood, true, s.event);
    const before = s.prestige.slice(), tBefore = s.tracks.slice();
    const shift = trackShift(r.outcome, s.event);
    s.tracks = tracksAfter(s.tracks, p, r.outcome, s.event);
    for (let i = 0; i < N; i++) {
      const raw = before[i] + r.delta[i];
      if (raw < 0) r.items[i].push({ label: '民望不低于 0', delta: -raw });
      s.prestige[i] = Math.max(0, raw);
    }
    const steps = [];
    const L = [];
    if (r.strong > 1) L.push(`${r.strong} 人同时强硬表态，撞车：每张声量降为 ${RULES.clashVol}`);
    else if (r.strong === 1) L.push(`只有 ${nm(s, plays.findIndex(x => x.card === 'strong'))} 强硬表态，声量 ${moodVolume('strong', s.mood, s.event)}`);
    for (let i = 0; i < N; i++) if (plays[i].card !== 'rest') {
      const b = plays[i].card === 'strong' ? 0 : moodVolume(plays[i].card, s.mood) - CARDS[plays[i].card].vol;
      L.push(`${nm(s, i)}「${CARDS[plays[i].card].name}」声量 ${r.baseVol[i]}${b ? `（含舆情 +${b}）` : ''}`);
    }
    steps.push({ title: '撞车与舆情', lines: L });
    const S = [];
    plays.forEach((x, i) => {
      if (x.card !== 'second') return;
      const tc = plays[x.target].card;
      S.push(tc === 'second' || tc === 'rest'
        ? `${nm(s, x.target)} 打出${CARDS[tc].name}，${nm(s, i)} 按自己写的立场：${STANCE[r.stance[i]]}`
        : `${nm(s, i)} 附议 ${nm(s, x.target)}，立场为${STANCE[r.stance[i]]}`);
    });
    if (S.length) steps.push({ title: '附议立场', lines: S });
    if (r.queries.length) steps.push({ title: '质询', lines: r.queries.map(q => q.hit
      ? `${nm(s, q.from)} 质询 ${nm(s, q.to)}，命中「${CARDS[plays[q.to].card].name}」：声量归 0`
      : `${nm(s, q.from)} 质询 ${nm(s, q.to)}，落空`) });
    const side = k => { const v = []; for (let i = 0; i < N; i++) if (r.stance[i] === k) v.push(`${nm(s, i)} ${r.vol[i]}`); return v.join(' + ') || '无人'; };
    steps.push({ title: '声量合计', lines: [`支持 ${r.forVol} = ${side('for')}`, `反对 ${r.againstVol} = ${side('against')}`] });
    const vows = SEAT_IDS.filter(i => plays[i].pledge);
    vows.forEach(i => { s.pledged[i] = s.round; });
    if (vows.length) steps.push({ title: '军令状', lines: vows.map(i => (r.top === i ? `${nm(s, i)} 是获胜方里唯一声量最高的，军令状兑现，得 ${RULES.vowWin}` : `${nm(s, i)} 没能成为获胜方里唯一声量最高的，军令状落空，失 ${RULES.vowLoss}`)) });

    const trackChange = [];
    [p.x, p.y].forEach((k, n) => {
      if (!r.outcome) return;
      const want = shift[n];
      const got = s.tracks[k] - tBefore[k];
      trackChange.push(`${TRACKS[k]} ${sign(got)}${got !== want ? '（已到边界）' : ''}`);
    });
    const rested = [];
    for (let i = 0; i < N; i++) {
      s.played[i].push(plays[i].card);
      if (plays[i].card === 'rest') { rested.push(i); s.played[i] = []; }
    }
    const net = s.prestige.map((v, i) => v - before[i]);
    const rec = {
      round: s.round, proposal: p.id, mood: s.mood, event: s.event, chair: s.chair, speeches: s.speeches.slice(), plays: plays.map(x => Object.assign({}, x)),
      stance: r.stance, vol: r.vol, forVol: r.forVol, againstVol: r.againstVol, outcome: r.outcome,
      strong: r.strong, rest: r.rest, top: r.top, queries: r.queries, items: r.items, net,
      prestige: s.prestige.slice(), tracksBefore: tBefore, tracks: s.tracks.slice(), rested
    };
    s.history.push(rec);
    push(s, 'result', -1, '亮牌：' + plays.map((x, i) => `${nm(s, i)}${playText(s, x)}`).join('；'), { type: 'reveal', plays: rec.plays });
    const verdict = r.outcome === 'for' ? '提案通过' : r.outcome === 'against' ? '提案否决' : '提案搁置';
    push(s, 'result', -1, `支持 ${r.forVol} 对 反对 ${r.againstVol}，${verdict}。${trackChange.join('，') || '国策轨不变'}。`,
      { type: 'tally', forVol: r.forVol, againstVol: r.againstVol, outcome: r.outcome, steps, stance: r.stance, vol: r.vol, tracks: rec.tracks });
    push(s, 'result', -1, '民望变化：' + net.map((d, i) => `${nm(s, i)} ${sign(d)}`).join('，') + '。' + (rested.length ? rested.map(i => nm(s, i)).join('、') + ' 收回全部手牌。' : ''),
      { type: 'payout', items: r.items, net, prestige: rec.prestige, played: s.played.map(x => x.slice()), rested });
  }

  function finish(s) {
    const scores = s.prestige.map((pr, i) => { const pl = platformOf(i, s.tracks), se = s.secrets && secretHit(s.secrets[i], s.tracks) ? RULES.secretPoints : 0; return { seat: i, prestige: pr, platform: pl, secret: se, total: pr + pl + se }; });
    const cmp = (a, b) => b.total - a.total || b.platform - a.platform || b.prestige - a.prestige;
    const ranked = scores.slice().sort(cmp);
    const winners = ranked.filter(x => cmp(x, ranked[0]) === 0).map(x => x.seat);
    const tie = ranked.filter(x => x.total === ranked[0].total).length > 1;
    const reason = `${winners.map(i => nm(s, i)).join('、')} 以总分 ${ranked[0].total} ${winners.length > 1 ? '并列获胜' : tie ? '平分后按纲领分、民望决出胜者' : '获胜'}`;
    s.phase = 'over'; s.turn = null;
    if (s.secrets) push(s, 'result', -1, '密令揭晓：' + s.secrets.map((x, i) => `${nm(s, i)}「${secretText(x)}」${scores[i].secret ? '达成 +' + scores[i].secret : '未达成'}`).join('；') + '。', { type: 'secrets', secrets: s.secrets, got: scores.map(x => x.secret) });
    s.result = { winners, scores, ranking: ranked.map(x => x.seat), reason };
    push(s, 'system', -1, `议会闭幕。${reason}。`, { type: 'over' });
  }

  /* ---------- 终局颁奖：全部由公开历史推出 ---------- */
  function awards(s) {
    const zero = () => new Array(N).fill(0), c = { top: zero(), lie: zero(), said: zero(), hit: zero(), got: zero(), clash: zero(), vow: zero(), fool: zero() };
    const lead = []; // 每回合结束时的领先者（并列则为 -1）
    s.history.forEach(h => {
      if (h.top >= 0) c.top[h.top]++;
      h.queries.forEach(q => { if (q.hit) c.hit[q.from]++; });
      for (let i = 0; i < N; i++) {
        const sp = h.speeches[i], p = h.plays[i];
        if (h.queries.some(q => q.hit && q.to === i)) c.got[i]++;
        if (p.card === 'strong' && h.strong > 1) c.clash[i]++;
        if (p.pledge) c[h.top === i ? 'vow' : 'fool'][i] = h.round;
        const a = sp.claim ? sp.claim === p.card : null, b = sp.stance !== 'undecided' && h.stance[i] ? sp.stance === h.stance[i] : null;
        if (a === null && b === null) continue;
        c.said[i]++; if (a === false || b === false) c.lie[i]++;
      }
      const t = h.prestige.map((v, i) => v + platformOf(i, h.tracks)), m = Math.max.apply(null, t);
      lead.push(t.filter(v => v === m).length === 1 ? t.indexOf(m) : -1);
    });
    const out = [];
    const best = (title, arr, min, text) => {
      const m = Math.max.apply(null, arr); if (m < min) return;
      const who = [0, 1, 2, 3, 4].filter(i => arr[i] === m); if (who.length > 2) return;
      out.push({ title, seats: who, text: text(m) });
    };
    if (s.result && s.result.winners.length === 1) {
      const w = s.result.winners[0]; let k = lead.length;
      while (k > 0 && lead[k - 1] === w) k--;
      if (k === lead.length && s.result.scores[w].secret && lead[k - 1] >= 0) out.push({ title: '密令翻盘', seats: [w], text: `明面上落后，亮出密令加 ${s.result.scores[w].secret} 分反超` });
      else if (k === lead.length) out.push({ title: '压哨胜出', seats: [w], text: s.result.scores[w].secret ? '明面上并列，靠密令胜出' : '总分打平，靠同分规则拿下' });
      else if (k >= 7) out.push({ title: '后来居上', seats: [w], text: k === lead.length - 1 ? '最后一回合才反超' : `第 ${k + 1} 回合才反超，一直领先到闭幕` });
      else out.push({ title: '一路领跑', seats: [w], text: `从第 ${k + 1} 回合起再没让出头名` });
    }
    const vows = (k, title, text) => { const who = SEAT_IDS.filter(i => c[k][i]); if (who.length && who.length <= 2) out.push({ title, seats: who, text: `${who.map(i => `第 ${c[k][i]} 回合`).join('、')}${text}` }); };
    vows('vow', '军令如山', '立下军令状并兑现'); vows('fool', '立状翻车', '的军令状没能兑现');
    best('全场最响', c.top, 2, n => `${n} 次独占最高声量`);
    best('首席监察', c.hit, 2, n => `质询命中 ${n} 次`);
    best('众矢之的', c.got, 2, n => `${n} 个回合被质询问倒`);
    best('追尾专业户', c.clash, 2, n => `强硬撞车 ${n} 次`);
    best('最佳演员', c.lie, 3, n => `${n} 个回合说一套做一套`);
    best('一诺千金', c.said.map((n, i) => (n >= 5 && c.lie[i] === 0 ? n : 0)), 5, n => `${n} 次表态全部兑现`);
    return out;
  }

  /*
   * 事后看：别人出牌不变时，这一席换哪种出法本回合得分最高（民望 + 纲领分，不计密令和留牌）。
   * gain 为 0 表示已经没有更好的出法。
   */
  function hindsight(s, round, seat) {
    const h = s.history[round - 1], used = [], p = PROPOSALS[h.proposal - 1];
    const had = round > 1 ? s.history[round - 2].prestige[seat] : RULES.startPrestige;
    for (let k = 0; k < round - 1; k++) { const c = s.history[k].plays[seat].card; if (c === 'rest') used.length = 0; else used.push(c); }
    const score = play => {
      const plays = h.plays.slice(); plays[seat] = play;
      const r = settle(plays, h.mood, false, h.event);
      return Math.max(-had, r.delta[seat]) + platformOf(seat, tracksAfter(h.tracksBefore, p, r.outcome, h.event)) - platformOf(seat, h.tracksBefore);
    };
    const actual = score(h.plays[seat]); let best = h.plays[seat], top = actual;
    for (const card of handOf(used)) for (const stance of card === 'rest' ? [null] : ['for', 'against']) for (let t = 0; t < (CARDS[card].target ? N : 1); t++) {
      if (CARDS[card].target && t === seat) continue;
      const play = { card, stance, target: CARDS[card].target ? t : null };
      if (h.plays[seat].pledge && card !== 'rest') play.pledge = true; // 立没立军令状照旧，只比出牌
      const v = score(play);
      if (v > top) { top = v; best = play; }
    }
    return { play: best, actual, gain: top - actual };
  }

  function isOver(s) { return s.phase === 'over' ? s.result : null; }

  /* ---------- 视图：状态不可变，因此可以共享引用 ---------- */
  function viewFor(s, seat) {
    const god = seat === 'god';
    const v = {
      seat, round: s.round, rounds: RULES.rounds, phase: s.phase, turn: s.turn, chair: s.chair, mood: s.mood,
      event: s.event, nextEvent: s.events[s.round] || null,
      proposal: s.deck[s.round - 1], next: s.deck[s.round] || null,
      seats: s.seats.map(x => ({ name: x.name, human: x.human })),
      tracks: s.tracks, prestige: s.prestige, played: s.played, speeches: s.speeches,
      locked: s.locks.map(Boolean), history: s.history,
      log: s.log.filter(e => god || e.visibleTo === 'all' || e.visibleTo.includes(seat)),
      result: s.result
    };
    v.pledged = s.pledged; v.usePledge = s.options.pledges !== false;
    v.useSecrets = !!s.secrets;
    v.secrets = s.phase === 'over' || god ? s.secrets : null;
    if (seat >= 0) { v.myLock = s.locks[seat]; v.mySecret = s.secrets ? s.secrets[seat] : null; }
    if (god) { v.locks = s.locks; v.deck = s.deck; v.events = s.events; }
    return v;
  }

  NS.game = {
    createGame, legalActions, canPledge, applyAction, viewFor, isOver, awards, hindsight,
    settle, handOf, platformOf, tracksAfter, trackShift, moodVolume, makeRng, sign, STANCE
  };
})(typeof window !== 'undefined' ? window : globalThis);
