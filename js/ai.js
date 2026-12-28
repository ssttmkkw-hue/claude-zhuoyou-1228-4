/* 火星议会 · AI：公开信息建模、分层思考、人格，以及不碰 DOM 的牌桌调度 */
(function (root) {
  const NS = root.MarsCouncil = root.MarsCouncil || {};
  const D = NS.data, G = NS.game, DLG = NS.dialogue;
  const { PARTIES, PERSONAS, CARDS, CARD_ORDER, PROPOSALS, TRACKS, DIFFICULTY, SECRETS, RULES } = D;
  const N = 5, SEATS = [0, 1, 2, 3, 4];

  // 已打出 n 张时，对手选择休会的相对权重（公开可预期）
  const REST_WEIGHT = [0.05, 0.12, 0.3, 0.7, 1.4, 3, 1];

  // 可调参数，由新旧版本对战选出。kinds：初次见面时，对手属于「凭直觉、会推演、还会猜人」三类的先验
  const TUNE = {
    kinds: [0.12, 0.38, 0.5], l2rate: 1, l2n: 24, l2temp: 1, l2trust: 0.6, // L2 采样数、对手的失误程度、对其发言的采信程度
    lean: 1.1, noise: 0.1, future: 1,                      // 立场对收益差的敏感度、随手乱投的比例、是否按终局期望估国策
    pay: { strong: 1.2, data: 0.9, joke: 0.9, please: 1.4, second: 0.8, query: 0.9, rest: 0.2 }, // 每张牌平均能挣几分，用来推算手牌价值
    swing: 0.8, hand: 1,                                  // 各回合行情的起伏（越大，手里选择越多越值钱）；手牌价值的权重
    rep: 1,                                               // 是否参考 AI 代表公开的性格
    tauBase: 0.5, tauRound: 2.4,                          // 胜率估计的不确定度：基数 + 系数×√剩余回合
    oddsBase: 0.5, oddsRound: 2.4,                        // 界面显示的胜率，按实际对局校准
    vowMean: 0.3, vowSd: 0.8, vowCut: [0.22, 0.06],         // 对「能兑现」总是偏乐观，按 L1、L2 的实测偏差打折；军令状在普通回合能换来的好处，用来推算「再等等」值多少
    rival: 1                                              // 0 只看自己得分，1 完全按胜率
  };
  const SAMPLES = { easy: 60, normal: 80, hard: 200 };

  // 突发事件让哪些牌更（不）抢手
  const EVENT_PULL = {
    live: { strong: 1.2, rest: 0.7 }, mic: { strong: 0.6 }, amnesty: { query: 1.8 },
    purge: { strong: 0.8, second: 0.7, query: 1.1 }, coalition: { second: 1.8, query: 1.2 }, grant: { strong: 1.2 }
  };

  /* ---------- 记忆：只由公开历史更新 ---------- */
  function createMemory(seat) {
    return {
      seat, seen: 0, consist: [0.65, 0.65, 0.65, 0.65, 0.65],
      freq: SEATS.map(() => { const o = {}; CARD_ORDER.forEach(c => { o[c] = 1; }); return o; }),
      kind: SEATS.map(() => TUNE.kinds.slice()), guess: null, // 每位对手属于三种思考方式的概率，以及上次锁牌时的三种预测
      emotion: 'calm', quiet: 0, calledRound: 0, plan: null
    };
  }
  function speechKept(sp, play, stance) { // 言行是否一致；没有可核对的内容返回 null
    if (!sp || sp.skipped) return null;
    let n = 0, ok = 0;
    if (sp.claim) { n++; if (sp.claim === play.card) ok++; }
    if (sp.stance !== 'undecided' && stance) { n++; if (sp.stance === stance) ok++; }
    return n ? ok / n : null;
  }
  function updateMemory(mem, view) {
    if (!mem.met) { mem.met = true; SEATS.forEach(i => { const w = personaAt(view, i); if (w) mem.consist[i] = w.honesty; }); } // 初次见面，先按名声估计守信程度
    for (; mem.seen < view.history.length; mem.seen++) {
      const h = view.history[mem.seen];
      for (let i = 0; i < N; i++) {
        mem.freq[i][h.plays[i].card] += 1;
        const k = speechKept(h.speeches[i], h.plays[i], h.stance[i]);
        if (k !== null) mem.consist[i] = mem.consist[i] * 0.75 + k * 0.25;
      }
      if (mem.guess && mem.guess.round === h.round) mem.guess.of.forEach((g, i) => { // 哪种预测更准，就更信哪种
        if (!g) return;
        const c = h.plays[i].card, st = h.plays[i].stance;
        const w = mem.kind[i].map((p, k) => p * ((g[k].p[c] || 0) + 0.02) * (st && c !== 'second' ? (st === 'for' ? g[k].f : 1 - g[k].f) : 1)), sum = w.reduce((a, b) => a + b, 0);
        mem.kind[i] = w.map((v, k) => 0.94 * v / sum + 0.06 * TUNE.kinds[k]); // 留一点余地，对手可能换人或换路数
      });
      // 情绪
      const d = h.net[mem.seat], tot = totals(h.prestige, h.tracks), gap = Math.max.apply(null, tot) - tot[mem.seat];
      if (d < 0) { mem.emotion = 'annoyed'; mem.quiet = 0; }
      else if (d >= 2) { mem.emotion = 'smug'; mem.quiet = 0; }
      else {
        mem.quiet++;
        if (mem.emotion === 'annoyed' && mem.quiet >= 2) mem.emotion = 'calm';
        if (mem.emotion === 'smug' && mem.quiet >= 2) mem.emotion = 'calm';
        if (mem.emotion === 'calm' && gap >= 6) mem.emotion = 'anxious';
        else if (mem.emotion === 'anxious' && gap < 4) mem.emotion = 'calm';
      }
    }
    if (mem.calledRound !== view.round && view.speeches.some(s => s && s.target === mem.seat && (s.intent === 'callout' || s.intent === 'calloutCard'))) {
      mem.calledRound = view.round; mem.emotion = 'annoyed'; mem.quiet = 0;
    }
  }
  function totals(prestige, tracks) { return SEATS.map(i => prestige[i] + G.platformOf(i, tracks)); }

  // 估算各席胜率：总分差除以剩余不确定度，再做 softmax
  // history 不为空时，把国策的终局展望和从公开投票推断的密令也算进去
  function winOdds(prestige, tracks, left, history) {
    const post = history ? readSecrets(history) : null;
    const t = SEATS.map(i => prestige[i] + platformValue(i, tracks, left) + (post ? secretValue(i, post[i], tracks, left) : 0)), tau = TUNE.oddsBase + TUNE.oddsRound * Math.sqrt(left), m = Math.max.apply(null, t);
    const w = t.map(v => Math.exp((v - m) / tau)), s = w.reduce((a, b) => a + b, 0);
    return w.map(v => v / s);
  }

  /*
   * 国策轨的终局展望：每回合一条轨有 1/5 概率当第一条、1/5 当第二条，胜负各半。
   * OUTLOOK[剩余回合][当前值+3] = { mean, high, low }，high / low 是密令两种条件的达成概率。
   */
  const OUTLOOK = (function () {
    const lo = RULES.trackMin, hi = RULES.trackMax, size = hi - lo + 1, out = [];
    const at = (row, v) => row[Math.max(lo, Math.min(hi, v)) - lo];
    out.push(Array.from({ length: size }, (_, i) => ({ mean: i + lo, high: i + lo >= RULES.secretHigh ? 1 : 0, low: i + lo <= RULES.secretLow ? 1 : 0 })));
    for (let n = 1; n <= RULES.rounds; n++) {
      const p = out[n - 1];
      out.push(p.map((x, i) => {
        const v = i + lo, o = {};
        for (const k in x) o[k] = 0.6 * x[k] + 0.1 * (at(p, v + 2)[k] + at(p, v - 1)[k] + at(p, v - 1)[k] + at(p, v + 1)[k]);
        return o;
      }));
    }
    return out;
  })();
  const outlook = (left, v) => OUTLOOK[left][v - RULES.trackMin];
  const secretValue = (i, w, tracks, left) => RULES.secretPoints * w.reduce((a, p, m) => a + (p ? p * secretOdds(SECRETS[i][m], tracks, left) : 0), 0);
  const secretOdds = (x, tracks, left) => outlook(left, tracks[x.track])[x.high ? 'high' : 'low'];
  function platformValue(i, tracks, left) { // 终局纲领分的期望
    if (!TUNE.future) return G.platformOf(i, tracks);
    let v = 0; for (let k = 0; k < N; k++) if (PARTIES[i].coef[k]) v += PARTIES[i].coef[k] * outlook(left, tracks[k]).mean;
    return v;
  }
  /*
   * 手牌价值表：HAND[剩余回合][手牌位图]。每回合从手里挑一张，收益为平均收益加随机行情，
   * 打掉就少一张，休会则全部收回；倒推得到「留着这手牌还能多挣几分」。
   */
  const FULL = (1 << CARD_ORDER.length) - 1, BIT = {};
  CARD_ORDER.forEach((c, k) => { BIT[c] = 1 << k; });
  let HAND = null;
  function retune() {
    HAND = [new Float64Array(FULL + 1)];
    for (let n = 1; n <= RULES.rounds; n++) {
      const row = new Float64Array(FULL + 1), prev = HAND[n - 1], b = TUNE.swing;
      for (let m = 1; m <= FULL; m++) {
        let s = 0;
        for (const c of CARD_ORDER) if (m & BIT[c]) s += Math.exp((TUNE.pay[c] + prev[c === 'rest' ? FULL : m & ~BIT[c]]) / b);
        row[m] = b * Math.log(s);
      }
      HAND.push(row);
    }
  }
  retune();
  // 留着军令状不用的价值：每回合遇到一个随机机会，比再等下去更好才用
  function holdValue(left) {
    let w = 0; const q = [-1.53, -0.89, -0.49, -0.16, 0.16, 0.49, 0.89, 1.53];
    for (let n = 0; n < left; n++) w = q.reduce((a, z) => a + Math.max(w, TUNE.vowMean + TUNE.vowSd * z), 0) / q.length;
    return w;
  }
  const vowMean = p => p * RULES.vowWin - (1 - p) * RULES.vowLoss; // 兑现概率 → 期望得分
  const maskOf = hand => hand.reduce((a, c) => a | BIT[c], 0);
  // 打出这张牌后，手牌价值比「原封不动」多多少（休会为正，其余为负）
  const handShift = (left, mask, card) => TUNE.hand * (HAND[left][card === 'rest' ? FULL : mask & ~BIT[card]] - HAND[left][mask]);
  const lean = gap => TUNE.noise / 2 + (1 - TUNE.noise) / (1 + Math.exp(-TUNE.lean * gap));

  /* 从公开投票反推密令：每席四种可能，返回各自的概率（顺序同 SECRETS） */
  function readSecrets(history) {
    const post = SECRETS.map(a => a.map(() => 1 / a.length));
    history.forEach(h => {
      const prop = PROPOSALS[h.proposal - 1], left = RULES.rounds - h.round;
      const a = G.tracksAfter(h.tracksBefore, prop, 'for', h.event), b = G.tracksAfter(h.tracksBefore, prop, 'against', h.event);
      for (let i = 0; i < N; i++) {
        const p = h.plays[i]; if (!p.stance || p.card === 'second') continue; // 休会没有立场，附议跟的是别人
        const g = platformValue(i, a, left) - platformValue(i, b, left);
        let sum = 0;
        post[i] = post[i].map((w, m) => {
          const x = SECRETS[i][m], f = lean(g + RULES.secretPoints * (secretOdds(x, a, left) - secretOdds(x, b, left)));
          const v = w * (p.stance === 'for' ? f : 1 - f); sum += v; return v;
        }).map(v => v / sum);
      }
    });
    return post;
  }

  /* ---------- 局面摘要 ---------- */
  function buildContext(view, mem) {
    const prop = PROPOSALS[view.proposal - 1];
    const tFor = G.tracksAfter(view.tracks, prop, 'for', view.event), tAg = G.tracksAfter(view.tracks, prop, 'against', view.event);
    const left = view.rounds - view.round;
    const ctx = {
      view, mem, prop, mood: view.mood, event: view.event, left,
      tau: TUNE.tauBase + TUNE.tauRound * Math.sqrt(left), base: [],
      hands: view.played.map(G.handOf), masks: view.played.map(p => maskOf(G.handOf(p))), gap: [],
      val: [], gainFor: [], gainAg: [], lean: [], leans: [] // 含终局展望与密令的估值，只用于决策
    };
    const post = view.useSecrets ? readSecrets(view.history) : null;
    if (post && view.mySecret) post[view.seat] = SECRETS[view.seat].map(x => (x.track === view.mySecret.track && x.high === view.mySecret.high ? 1 : 0));
    ctx.post = post;
    for (let i = 0; i < N; i++) {
      const now = G.platformOf(i, view.tracks);
      ctx.base[i] = view.prestige[i] + now;
      ctx.gap[i] = G.platformOf(i, tFor) - G.platformOf(i, tAg);
      const worth = t => platformValue(i, t, left) + (post ? secretValue(i, post[i], t, left) : 0);
      const v0 = worth(view.tracks);
      ctx.val[i] = view.prestige[i] + v0;
      ctx.gainFor[i] = worth(tFor) - v0;
      ctx.gainAg[i] = worth(tAg) - v0;
      ctx.lean[i] = ctx.gainFor[i] - ctx.gainAg[i];
      const g = platformValue(i, tFor, left) - platformValue(i, tAg, left);
      ctx.leans[i] = post ? SECRETS[i].map((x, m) => [post[i][m], g + RULES.secretPoints * (secretOdds(x, tFor, left) - secretOdds(x, tAg, left))]) : [[1, g]];
    }
    ctx.l0 = SEATS.map(i => l0Model(ctx, i));
    return ctx;
  }

  /* L0：手牌、舆情、历史频率 → 牌的概率；纲领差 → 立场概率；再按言行一致率修正 */
  function l0Model(ctx, i) {
    const { view, mem } = ctx, hand = ctx.hands[i], used = view.played[i].length, sp = view.speeches[i];
    const w = hand.map(c => {
      let v = mem.freq[i][c];
      if (c === 'rest') return v * REST_WEIGHT[used] * (ctx.left === 0 ? 0.4 : 1) * (view.event === 'live' ? 0.7 : 1);
      if (G.moodVolume(c, view.mood, view.event) > CARDS[c].vol || (c === 'please' && view.mood === '亢奋')) v *= 1.5;
      if (view.event && EVENT_PULL[view.event][c]) v *= EVENT_PULL[view.event][c];
      return v;
    });
    let sum = w.reduce((a, b) => a + b, 0);
    if (sp && sp.claim) {
      const k = hand.indexOf(sp.claim), h = mem.consist[i] * 0.6;
      for (let j = 0; j < w.length; j++) w[j] = w[j] * (1 - h) + (j === k ? sum * h : 0);
      sum = w.reduce((a, b) => a + b, 0);
    }
    let pf = ctx.leans[i].reduce((a, x) => a + x[0] * lean(x[1]), 0);
    if (sp && !sp.skipped) {
      const h = Math.min(0.95, Math.max(0.05, mem.consist[i]));
      if (sp.stance === 'for') pf = pf * h / (pf * h + (1 - pf) * (1 - h));
      else if (sp.stance === 'against') pf = pf * (1 - h) / (pf * (1 - h) + (1 - pf) * h);
      else pf = pf * 0.85 + 0.075;
    }
    const others = SEATS.filter(j => j !== i);
    const prey = others.filter(j => ctx.hands[j].includes('strong') || ctx.hands[j].includes('second'));
    return { hand, p: w.map(x => x / sum), pf, others, prey: prey.length ? prey : others };
  }
  function sampleL0(m, rng) {
    let r = rng(), k = 0;
    while (k < m.p.length - 1 && (r -= m.p[k]) > 0) k++;
    const card = m.hand[k];
    if (card === 'rest') return { card, stance: null, target: null };
    const stance = rng() < m.pf ? 'for' : 'against';
    let target = null;
    if (card === 'second') target = m.others[Math.floor(rng() * m.others.length)];
    else if (card === 'query') target = m.prey[Math.floor(rng() * m.prey.length)];
    return { card, stance, target };
  }

  /* ---------- 候选与估值 ---------- */
  function candidates(ctx, seat) {
    const out = [];
    for (const card of ctx.hands[seat]) {
      if (card === 'rest') { out.push({ card, stance: null, target: null }); continue; }
      for (const stance of ['for', 'against']) {
        if (CARDS[card].target) { for (const t of SEATS) if (t !== seat) out.push({ card, stance, target: t }); } else out.push({ card, stance, target: null });
      }
    }
    return out;
  }
  /*
   * mean：自己这回合的预期得分（含纲领与手牌价值）。
   * util：换算成「分」的胜率变化。把五人总分差放进 softmax 估胜率，
   * 所以落后者会主动拦领先者，末回合只认能不能赢。rival=false 时不算，等于 mean。
   */
  function evaluate(ctx, seat, cands, sampler, n, rival, vow) { // vow：可以立军令状时传入兑现概率的折扣，否则为 null
    const can = typeof vow === 'number', K = cands.length, sum = new Array(K).fill(0), sq = new Array(K).fill(0);
    const pr = ctx.view.prestige, tau = ctx.tau;
    const vwin = new Array(K).fill(0), side = new Array(K).fill(0), up = Math.exp(-RULES.vowWin / tau), down = Math.exp(RULES.vowLoss / tau); // 立军令状后的胜率，和兑现的次数
    const win = new Array(K).fill(0), tot = [0, 0, 0, 0, 0];
    const spend = SEATS.map(j => { const o = {}; ctx.hands[j].forEach(c => { o[c] = handShift(ctx.left, ctx.masks[j], c); }); return o; });
    const future = cands.map(c => spend[seat][c.card]);
    const share = t => { let s = 0; for (let j = 0; j < N; j++) s += Math.exp((t[j] - t[seat]) / tau); return 1 / s; };
    const p0 = Math.min(0.9, Math.max(0.05, share(ctx.val))), unit = tau / (p0 * (1 - p0));
    const plays = [null, null, null, null, null];
    for (let s = 0; s < n; s++) {
      for (let j = 0; j < N; j++) if (j !== seat) plays[j] = sampler(j);
      for (let k = 0; k < K; k++) {
        plays[seat] = cands[k];
        const r = G.settle(plays, ctx.mood, false, ctx.event), pf = r.outcome === 'for' ? ctx.gainFor : r.outcome === 'against' ? ctx.gainAg : null;
        const u = Math.max(-pr[seat], r.delta[seat]) + (pf ? pf[seat] : 0) + future[k];
        if (rival) {
          for (let j = 0; j < N; j++) tot[j] = ctx.val[j] + Math.max(-pr[j], r.delta[j]) + (pf ? pf[j] : 0) + spend[j][plays[j].card];
          const p = share(tot); win[k] += p;
          if (can) vwin[k] += 1 / (1 + (1 / p - 1) * (r.top === seat ? up : down));
        }
        if (r.top === seat) side[k]++;
        sum[k] += u; sq[k] += u * u;
      }
    }
    const hold = can ? holdValue(ctx.left) * (rival ? 1 : 0.3) : 0; // 新手沉不住气
    return cands.map((c, k) => {
      const mean = sum[k] / n;
      const raw = side[k] / n, right = can ? Math.max(0, raw - vow) : raw;
      let gain = -1;
      if (can && c.card !== 'rest') gain = (rival ? (vwin[k] - win[k]) / n * unit : vowMean(raw)) - (raw - right) * (RULES.vowWin + RULES.vowLoss) - hold;
      return { play: c, mean, win: win[k] / n, right, vow: gain, util: rival ? mean * (1 - TUNE.rival) + TUNE.rival * (win[k] / n - p0) * unit : mean, sd: Math.sqrt(Math.max(0, sq[k] / n - mean * mean)) };
    });
  }
  function solveL1(ctx, seat, rng, n, rival, vow) {
    return evaluate(ctx, seat, candidates(ctx, seat), j => sampleL0(ctx.l0[j], rng), n, rival, vow);
  }
  /*
   * L2：把每名对手也当成会推演胜率的 L1，算出他对每种出法的偏好，
   * 按「越好越可能、但会失误」折成概率（量化应答），再结合他说过的话。
   */
  const personaAt = (view, j) => (TUNE.rep && !view.seats[j].human ? PERSONAS[PARTIES[j].id] : null); // 性格写在纲领页上，人人可见
  const drawFrom = (m, rng) => { let r = rng(), k = 0; while (k < m.p.length - 1 && (r -= m.p[k]) > 0) k++; return m.list[k].play; };
  // others 不为空时，假设 j 也在用这些模型猜别人
  function replyModel(ctx, j, rng, others) {
    const best = {}, who = personaAt(ctx.view, j), sp = ctx.view.speeches[j], h = ctx.mem.consist[j] * TUNE.l2trust;
    const evals = others ? evaluate(ctx, j, candidates(ctx, j), k => (rng() < TUNE.kinds[0] ? sampleL0(ctx.l0[k], rng) : drawFrom(others[k], rng)), TUNE.l2n, true) : solveL1(ctx, j, rng, TUNE.l2n, true);
    evals.forEach(e => {
      let v = e.util + (who ? who.risk * e.sd * 0.5 + (who.fav === e.play.card ? 0.3 : 0) : 0);
      if (sp && !sp.skipped && sp.stance === e.play.stance) v += h;
      const b = best[e.play.card] || (best[e.play.card] = []); b.push({ play: e.play, score: v });
    });
    const list = Object.keys(best).map(c => best[c].sort((a, b) => b.score - a.score)[0]);
    const w = softWeights(list, TUNE.l2temp), sum = w.reduce((a, b) => a + b, 0), k = sp && sp.claim ? list.findIndex(x => x.play.card === sp.claim) : -1;
    return { list, p: w.map((x, i) => (k < 0 ? x / sum : (x / sum) * (1 - h) + (i === k ? h : 0))) };
  }
  /* 对每位对手的三种猜法：0 凭直觉（L0），1 会推演但不猜人（L1），2 还会猜别人（L1 对 L1） */
  function replyModels(ctx, seat, rng) {
    const first = SEATS.map(j => replyModel(ctx, j, rng));
    return first.map((m, j) => (j === seat ? null : [ctx.l0[j], m, replyModel(ctx, j, rng, first)]));
  }
  function predictions(m) { // { p: 各牌概率, f: 投支持的概率 }
    return m.map((x, n) => {
      const p = {}; let f = 0, w = 0;
      if (!n) { x.hand.forEach((c, k) => { p[c] = x.p[k]; }); return { p, f: Math.min(0.95, Math.max(0.05, x.pf)) }; }
      x.list.forEach((y, k) => { p[y.play.card] = x.p[k]; if (y.play.stance && y.play.card !== 'second') { w += x.p[k]; if (y.play.stance === 'for') f += x.p[k]; } });
      return { p, f: w ? Math.min(0.9, Math.max(0.1, f / w)) : 0.5 };
    });
  }
  function solveL2(ctx, seat, rng, n, vow) {
    const model = replyModels(ctx, seat, rng), kind = ctx.mem.kind;
    ctx.mem.guess = { round: ctx.view.round, of: model.map(m => m && predictions(m)) };
    const draw = j => { const r = rng(), k = kind[j]; return r < k[0] ? sampleL0(ctx.l0[j], rng) : drawFrom(model[j][r < k[0] + k[1] ? 1 : 2], rng); };
    return evaluate(ctx, seat, candidates(ctx, seat), draw, n, true, vow);
  }

  function softWeights(list, temp) {
    const m = list.reduce((a, b) => a + b.score, 0) / list.length;
    const sd = Math.sqrt(list.reduce((a, b) => a + (b.score - m) * (b.score - m), 0) / list.length) || 1;
    const top = Math.max.apply(null, list.map(x => x.score));
    return list.map(x => Math.exp((x.score - top) / sd / temp) * (x.weight || 1));
  }
  function softmaxPick(list, temp, rng) {
    const w = softWeights(list, temp);
    let r = rng() * w.reduce((a, b) => a + b, 0);
    for (let i = 0; i < list.length; i++) { r -= w[i]; if (r <= 0) return list[i]; }
    return list[list.length - 1];
  }
  const fmt = v => (Math.round(v * 100) / 100).toFixed(2).replace('-', '−');
  function playLabel(p, names) {
    return CARDS[p.card].name + (p.target !== null ? '→' + names[p.target] : '') + (p.stance ? '·' + G.STANCE[p.stance] : '') + (p.pledge ? '＋军令状' : '');
  }

  // 情绪只轻微修正抽样权重（不超过 15%）
  function moodWeight(emotion, card) {
    if (emotion === 'annoyed' && (card === 'strong' || card === 'query')) return 1.12;
    if (emotion === 'smug' && (card === 'strong' || card === 'joke')) return 1.1;
    if (emotion === 'anxious' && (card === 'please' || card === 'data')) return 1.1;
    return 1;
  }

  /* 打分：按人格调整后，每种牌只留最优写法，避免候选多的牌在抽样中占便宜 */
  function rank(evals, mem, persona, speech) {
    const best = {};
    evals.forEach(e => {
      let score = e.util + Math.max(0, e.vow), play = e.vow > 0 ? Object.assign({ pledge: true }, e.play) : e.play;
      if (persona) {
        score += persona.risk * e.sd * 0.5;
        if (persona.fav === e.play.card) score += 0.3;
      }
      const plan = mem.plan;
      if (speech && plan && plan.round === mem.round && !plan.lie) { // 说到做到的倾向
        const h = 0.35 * (persona ? persona.honesty : 0.65);
        if (speech.claim && speech.claim === e.play.card) score += h;
        if (speech.stance === e.play.stance) score += h;
      }
      const item = { play, right: e.right, mean: e.mean + (play.pledge ? vowMean(e.right) : 0), sd: e.sd, score, weight: moodWeight(mem.emotion, e.play.card) };
      if (!best[e.play.card] || score > best[e.play.card].score) best[e.play.card] = item;
    });
    return Object.keys(best).map(k => best[k]).sort((a, b) => b.score - a.score);
  }

  /* ---------- 辩论 ---------- */
  function decideSpeech(ctx, view, mem, persona, rng) {
    const me = view.seat, names = view.seats.map(s => s.name);
    const ranked = rank(solveL1(ctx, me, rng, 30, mem.difficulty !== 'easy'), mem, persona, null);
    const plan = ranked[0].play, gap = ctx.gap[me], want = ctx.lean[me];
    const truth = plan.stance || (want > 0.1 ? 'for' : want < -0.1 ? 'against' : 'undecided');
    const honesty = persona ? persona.honesty : 0.7;
    const honest = rng() < honesty;
    const hand = ctx.hands[me];
    const sp = { stance: truth, claim: null, target: null, intent: 'stance', slots: {} };
    let why = '';
    if (honest) {
      if (plan.card === 'rest' && rng() < 0.6) { sp.claim = 'rest'; sp.intent = 'claimRest'; why = '准备休会，照实说'; }
      else if (plan.card === 'strong' && rng() < 0.6) { sp.claim = 'strong'; sp.intent = 'bluff'; why = '真打算强硬，先喊出来吓退别人'; }
      else if (plan.card !== 'strong' && plan.card !== 'rest' && rng() < 0.22) { sp.claim = plan.card; sp.intent = 'claim'; why = '公开计划，换取信任'; }
      else {
        const o = extraIntent(ctx, view, mem, persona, rng, truth);
        if (o) { Object.assign(sp, o.sp); why = o.why; }
        else why = truth === 'undecided' ? '两种结果对我差不多' : gap && (gap > 0) !== (truth === 'for') ? '纲领上吃亏，但为了密令或民望仍选这边' : gap === 0 ? '纲领无差别，按民望收益选边' : `诚实表态，争取附议（两种结果的纲领分相差 ${Math.abs(gap)}）`;
      }
    } else {
      const canBluff = hand.includes('strong') && plan.card !== 'strong';
      const r = rng();
      if (canBluff && r < 0.55) { sp.claim = 'strong'; sp.intent = 'bluff'; why = `虚张声势：其实想打「${CARDS[plan.card].name}」`; }
      else if (truth !== 'undecided' && r < 0.8) { sp.stance = truth === 'for' ? 'against' : 'for'; why = `说反话：真实立场是${G.STANCE[truth]}`; }
      else { sp.stance = 'undecided'; why = '隐藏立场，不给别人线索'; }
    }
    mem.plan = { round: view.round, lie: !honest, card: plan.card, stance: plan.stance };
    return {
      action: { type: 'speak', seat: me, stance: sp.stance, claim: sp.claim, target: sp.target, intent: sp.intent },
      say: sp,
      reason: `${why}。`,
      top: ranked.slice(0, 3).map(x => ({ label: playLabel(x.play, names), value: fmt(x.mean) })), level: 'L1'
    };
  }

  /* 可以据实喊话的内容：全部来自公开记录 */
  function facts(view, seat, ctx) {
    const out = { callout: [], calloutCard: [], remind: [], appeal: [], leader: [], suspect: [] };
    if (view.round >= 4) {
      const order = SEATS.slice().sort((a, b) => ctx.base[b] - ctx.base[a]), d = ctx.base[order[0]] - ctx.base[order[1]];
      if (order[0] !== seat && d >= 2) out.leader.push({ target: order[0], slots: { '数字': d } });
    }
    const last = view.history[view.history.length - 1];
    for (const t of SEATS) {
      if (t === seat) continue;
      if (last) {
        const sp = last.speeches[t];
        if (sp && !sp.skipped) {
          if (sp.stance !== 'undecided' && last.stance[t] && sp.stance !== last.stance[t]) out.callout.push({ target: t, slots: { '旧话': G.STANCE[sp.stance], '实际': G.STANCE[last.stance[t]] } });
          if (sp.claim && sp.claim !== last.plays[t].card) out.calloutCard.push({ target: t, slots: { '牌': CARDS[sp.claim].name, '实牌': CARDS[last.plays[t].card].name } });
        }
      }
      const n = 7 - view.played[t].length;
      if (ctx.post && view.round >= 4) { // 猜测，不是事实：只在公开投票的指向足够明显时才说
        const p = Math.max.apply(null, ctx.post[t]);
        if (p >= 0.6) out.suspect.push({ target: t, p, slots: { '密令': D.secretWish(SECRETS[t][ctx.post[t].indexOf(p)]) } });
      }
      if (n <= 3) out.remind.push({ target: t, slots: { '数字': DLG.NUM[n] } });
      for (const stance of ['for', 'against']) {
        const k = stance === 'for' ? ctx.prop.x : ctx.prop.y;
        const wins = stance === 'for' ? ctx.gap[t] > 0 : ctx.gap[t] < 0;
        if (PARTIES[t].coef[k] > 0 && wins && view.tracks[k] < D.RULES.trackMax) out.appeal.push({ target: t, stance, slots: { '轨': TRACKS[k], '立场': G.STANCE[stance] } });
      }
    }
    return out;
  }
  function extraIntent(ctx, view, mem, persona, rng, truth) {
    const f = facts(view, view.seat, ctx), id = persona ? persona.id : '';
    const pick = a => a[Math.floor(rng() * a.length)];
    const wrap = (intent, x, why) => ({ sp: { intent, target: x.target, slots: x.slots }, why });
    const nm = i => view.seats[i].name;
    if (f.leader.length && rng() < 0.3) { const x = f.leader[0]; return wrap('leader', x, `${nm(x.target)}领先 ${x.slots['数字']} 分，号召全场拦截`); }
    if (f.suspect.length && rng() < (id === 'xu' ? 0.3 : 0.18)) { const x = pick(f.suspect); return wrap('suspect', x, `从投票看，${nm(x.target)}有 ${Math.round(x.p * 100)}% 可能暗中想${x.slots['密令']}`); }
    if (f.callout.length && rng() < (id === 'xu' ? 0.6 : 0.35)) { const x = pick(f.callout); return wrap('callout', x, `${nm(x.target)}上回合言行不一，点出来降低其可信度`); }
    if (f.calloutCard.length && rng() < (id === 'xu' ? 0.45 : 0.25)) { const x = pick(f.calloutCard); return wrap('calloutCard', x, `${nm(x.target)}上回合预告的牌与实际不符`); }
    if (f.remind.length && rng() < (id === 'bai' ? 0.4 : 0.2)) { const x = pick(f.remind); return wrap('remind', x, `${nm(x.target)}手牌不多，提醒全场盯住`); }
    const same = f.appeal.filter(a => a.stance === truth && (truth === 'for' ? ctx.gap[view.seat] > 0 : ctx.gap[view.seat] < 0));
    if (same.length && rng() < (id === 'bai' ? 0.4 : 0.25)) { const x = pick(same); return wrap('appeal', x, `${nm(x.target)}与我利益一致，拉票`); }
    return null;
  }

  /* ---------- 锁牌 ---------- */
  function decideLock(ctx, view, mem, persona, rng) {
    const me = view.seat, names = view.seats.map(s => s.name), diff = mem.difficulty || 'normal';
    let level = 'L1';
    if (diff === 'easy') level = rng() < 0.5 ? 'L0' : 'L1';
    if (diff === 'hard') level = rng() < TUNE.l2rate ? 'L2' : 'L1';
    const vow = G.canPledge(view, me) ? (diff === 'easy' ? 0.05 : TUNE.vowCut[level === 'L2' ? 1 : 0]) : null;
    const evals = level === 'L2' ? solveL2(ctx, me, rng, SAMPLES[diff], vow) : solveL1(ctx, me, rng, SAMPLES[diff], diff !== 'easy', vow);
    const ranked = rank(evals, mem, persona, view.speeches[me]);
    let play;
    if (level === 'L0') play = sampleL0(ctx.l0[me], rng);
    else play = softmaxPick(ranked, DIFFICULTY[diff].temp, rng).play;
    const e = evals.find(x => x.play.card === play.card && x.play.stance === play.stance && x.play.target === play.target);
    let risk = null;
    SEATS.forEach(j => {
      if (j === me) return;
      const k = ctx.l0[j].hand.indexOf('strong');
      if (k >= 0 && (!risk || ctx.l0[j].p[k] > risk.p)) risk = { j, p: ctx.l0[j].p[k] };
    });
    const g = ctx.gap[me], greedy = Math.max.apply(null, evals.map(x => x.mean));
    const parts = [
      level === 'L0' ? `凭直觉打出「${CARDS[play.card].name}」` : `选「${CARDS[play.card].name}」，预期收益 ${fmt(e.mean)}`,
      g > 0 ? `提案通过比否决多 ${g} 纲领分` : g < 0 ? `提案否决比通过多 ${-g} 纲领分` : '提案结果不影响纲领分'
    ];
    if (level !== 'L0' && diff !== 'easy' && play.card === ranked[0].play.card && e.mean < greedy - 0.4) {
      const boss = SEATS.filter(j => j !== me).sort((a, b) => ctx.base[b] - ctx.base[a])[0];
      parts.push(ctx.base[boss] > ctx.base[me] ? `少拿 ${fmt(greedy - e.mean)} 分，换取压制领先的 ${names[boss]}` : `少拿 ${fmt(greedy - e.mean)} 分，优先守住对 ${names[boss]} 的优势`);
    }
    const sec = view.mySecret; if (sec && play.stance && (sec.track === ctx.prop.x || sec.track === ctx.prop.y)) parts.push(`密令要${D.secretWish(sec)}，${((sec.track === ctx.prop.x) === (play.stance === 'for')) === sec.high ? '这一票顺着它' : '这一票先顾别处'}`);
    if (risk) parts.push(`估计 ${names[risk.j]} 有 ${Math.round(risk.p * 100)}% 会强硬`);
    if (play.pledge) parts.push(`立军令状：估计有 ${Math.round(e.right * 100)}% 能兑现`);
    if (play.card === 'rest') parts.push(`可收回 ${8 - ctx.hands[me].length} 张牌`);
    return {
      action: Object.assign({ type: 'lock', seat: me, card: play.card, stance: play.stance, target: play.target }, play.pledge ? { pledge: true } : null),
      say: null, reason: parts.join('；') + '。', level,
      top: ranked.slice(0, 3).map(x => ({ label: playLabel(x.play, names), value: fmt(x.mean) }))
    };
  }

  /* 参谋：给真人看的分析。只读公开信息，用独立的随机数和记忆副本，不影响对局 */
  function advise(view, memory, rng) {
    const mem = JSON.parse(JSON.stringify(memory)), names = view.seats.map(s => s.name), me = view.seat;
    mem.difficulty = 'hard';
    updateMemory(mem, view); mem.round = view.round; mem.emotion = 'calm'; mem.plan = null;
    const ctx = buildContext(view, mem);
    const ranked = rank(solveL2(ctx, me, rng, SAMPLES.hard, view.phase === 'lock' && G.canPledge(view, me) ? TUNE.vowCut[1] : null), mem, null, null), blend = (j, get) => mem.guess.of[j].reduce((a, g, k) => a + mem.kind[j][k] * get(g), 0);
    return {
      top: ranked.slice(0, 3).map(x => ({ play: x.play, label: playLabel(x.play, names), value: fmt(x.mean) })),
      reads: SEATS.filter(j => j !== me).map(j => {
        const o = ctx.hands[j].map(card => ({ card, p: blend(j, g => g.p[card] || 0) })).sort((a, b) => b.p - a.p);
        const g = ctx.post ? Math.max.apply(null, ctx.post[j]) : 0;
        return { secret: g ? { p: g, wish: D.secretWish(SECRETS[j][ctx.post[j].indexOf(g)]) } : null, seat: j, cards: o.slice(0, 2), pf: blend(j, g => g.f), trust: mem.consist[j] };
      })
    };
  }

  /* 转折点：胜者的估计胜率涨得最多的那一回合。只用公开信息 */
  function turningPoint(s) {
    const w = s.result.winners[0], odds = (k, p, t) => winOdds(p, t, RULES.rounds - k, s.secrets ? s.history.slice(0, k) : null)[w];
    let from = odds(0, SEATS.map(() => RULES.startPrestige), [0, 0, 0, 0, 0]), best = null;
    s.history.forEach((h, n) => { const to = odds(n + 1, h.prestige, h.tracks); if (!best || to - from > best.to - best.from) best = { round: h.round, seat: w, from, to }; from = to; });
    return best;
  }

  /* 统一入口：只接收 viewFor 的结果 */
  function decide(view, memory, persona, rng) {
    updateMemory(memory, view);
    memory.round = view.round;
    const ctx = buildContext(view, memory);
    if (view.phase === 'debate') return decideSpeech(ctx, view, memory, persona, rng);
    if (view.phase === 'lock') return decideLock(ctx, view, memory, persona, rng);
    throw new Error('当前阶段不需要决策');
  }

  /* ---------- 牌桌：把引擎、五份独立记忆和对话串起来（不碰 DOM） ---------- */
  function createTable(opts) {
    const seed = String(opts.seed);
    const t = {
      seed, difficulty: opts.difficulty || 'normal', state: G.createGame({ seed, seats: opts.seats, options: { difficulty: opts.difficulty, events: opts.events !== false, secrets: opts.secrets !== false, pledges: opts.pledges !== false } }),
      levels: opts.levels || null, thoughts: {}, silent: !!opts.silent, ops: []
    };
    const minds = SEATS.map(i => {
      const memory = createMemory(i);
      memory.difficulty = (opts.levels && opts.levels[i]) || t.difficulty;
      return { memory, rng: G.makeRng(`ai:${seed}:${i}`) };
    });
    const talk = G.makeRng('talk:' + seed), picker = DLG.createPicker(talk);
    let interRound = 0, interAfter = -1, reviewRound = 0, queue = [], eventRound = 0;
    const personaOf = i => { const id = t.state.seats[i].persona; return id ? PERSONAS[id] : null; };
    const names = () => t.state.seats.map(s => s.name);
    const act = a => { t.state = G.applyAction(t.state, a); };

    function think(seat) {
      const r = decide(G.viewFor(t.state, seat), minds[seat].memory, personaOf(seat), minds[seat].rng);
      t.thoughts[`${t.state.round}:${t.state.phase}:${seat}`] = { reason: r.reason, top: r.top, level: r.level, emotion: minds[seat].memory.emotion };
      return r;
    }
    function say(seat, sp, voice) {
      const s = t.state, pid = voice !== undefined ? voice : s.seats[seat].persona;
      const text = DLG.speechText(picker, seat, pid, minds[seat].memory.emotion, sp, PROPOSALS[s.deck[s.round - 1] - 1], names());
      act({ type: 'speak', seat, stance: sp.stance, claim: sp.claim, target: sp.target, intent: sp.intent, text });
    }
    // 由同一套 AI 完成该座位的当前行动（也用于「替我决定」）
    function auto(seat) {
      const r = think(seat);
      if (r.action.type === 'speak') say(seat, r.say); else act(r.action);
      return r;
    }
    function chatter(seat, intent, slots) {
      const pid = seat >= 0 ? t.state.seats[seat].persona : null;
      act({ type: 'chatter', seat, text: picker.pick(seat, intent, pid, seat >= 0 ? minds[seat].memory.emotion : null, slots) });
    }
    function buildReactions() {
      const h = t.state.history[t.state.history.length - 1], nm = names(), out = [];
      const ai = i => !t.state.seats[i].human;
      const won = i => h.top === i, vows = SEATS.filter(i => h.plays[i].pledge && ai(i));
      if (vows.length) { const i = vows.find(x => !won(x)); if (i !== undefined) out.push([i, 'vowLost', {}]); else out.push([vows[0], 'vowKept', {}]); }
      if (h.outcome === null) out.push([-1, 'shelve', {}]);
      if (h.strong > 1) {
        const pool = SEATS.filter(i => ai(i) && h.plays[i].card !== 'strong');
        if (pool.length) out.push([pool[Math.floor(talk() * pool.length)], 'clash', { '数字': DLG.NUM[h.strong] }]);
      }
      const q = h.queries.filter(x => ai(x.from));
      const hit = q.find(x => x.hit), miss = q.find(x => !x.hit);
      if (hit) out.push([hit.from, 'hit', { '目标': nm[hit.to] }]);
      else if (miss && talk() < 0.6) out.push([miss.from, 'miss', { '目标': nm[miss.to] }]);
      if (h.top >= 0 && ai(h.top) && h.vol[h.top] === Math.max.apply(null, h.vol) && h.vol.filter(v => v === h.vol[h.top]).length === 1 && talk() < 0.35) out.push([h.top, 'win', {}]);
      const solo = h.rest === 1 ? h.plays.findIndex(p => p.card === 'rest') : -1;
      if (solo >= 0 && ai(solo) && talk() < 0.5) out.push([solo, 'solo', {}]);
      return out.slice(0, 2);
    }

    /* 推进一步。返回 'over' | 'human' | 'ok' */
    function next() {
      const s = t.state;
      if (s.phase === 'over') return 'over';
      if (s.phase === 'debate') {
        if (!t.silent && s.event && eventRound !== s.round) {
          eventRound = s.round;
          if (!s.speeches.some(Boolean)) { act({ type: 'chatter', seat: -1, text: D.EVENTS[s.event].line }); return 'ok'; }
        }
        if (interRound !== s.round) { // 每个发言阶段 25% 概率允许一次插话
          interRound = s.round;
          interAfter = talk() < 0.25 ? 1 + Math.floor(talk() * 4) : -1;
        }
        const spoken = s.speeches.filter(Boolean).length;
        if (!t.silent && interAfter === spoken) {
          interAfter = -1;
          const prev = (s.turn + N - 1) % N;
          const pool = SEATS.filter(i => i !== prev && i !== s.turn && !s.seats[i].human);
          if (pool.length && !s.speeches[prev].skipped) {
            chatter(pool[Math.floor(talk() * pool.length)], 'interject', { '目标': s.seats[prev].name });
            return 'ok';
          }
        }
        if (s.seats[s.turn].human) return 'human';
        auto(s.turn);
        return 'ok';
      }
      if (s.phase === 'lock') {
        for (let k = 0; k < N; k++) {
          const i = (s.chair + k) % N;
          if (!s.locks[i] && !s.seats[i].human) { auto(i); return 'ok'; }
        }
        return 'human';
      }
      // review
      if (reviewRound !== s.round) {
        reviewRound = s.round;
        SEATS.forEach(i => updateMemory(minds[i].memory, G.viewFor(s, i)));
        queue = t.silent ? [] : buildReactions();
      }
      if (queue.length) { const q = queue.shift(); if (q[0] < 0 || !t.state.seats[q[0]].human) { chatter(q[0], q[1], q[2]); return 'ok'; } }
      act({ type: 'next' });
      return 'ok';
    }
    t.waitingSeat = function () { // 正在等哪位真人
      const s = t.state;
      if (s.phase === 'debate' && s.seats[s.turn].human) return s.turn;
      if (s.phase === 'lock') { const i = s.seats.findIndex((x, k) => x.human && !s.locks[k]); if (i >= 0 && s.seats.every((x, k) => x.human || s.locks[k])) return i; }
      return -1;
    };
    /*
     * 对外的操作全部记账。整局由种子和这份流水唯一决定，刷新页面后重放即可续局。
     * 连续的 next 压缩成一个计数。
     */
    const API = {
      next, auto, act, say,
      take: (seat, name) => act({ type: 'seat', seat, human: true, name: name || 'kk' }),
      leave: seat => act({ type: 'seat', seat, human: false })
    };
    function call(name, args) {
      const r = API[name].apply(null, args), o = t.ops, n = o.length - 1;
      if (name !== 'next') o.push([name].concat(args)); else if (typeof o[n] === 'number') o[n]++; else o.push(1);
      return r;
    }
    t.next = () => call('next', []);
    t.auto = seat => call('auto', [seat]);
    t.act = a => call('act', [a]);
    t.say = (seat, sp, voice) => call('say', voice === undefined ? [seat, sp] : [seat, sp, voice]);
    t.takeSeat = (seat, name) => call('take', [seat, name]);
    t.leaveSeat = seat => call('leave', [seat]);
    t.replay = ops => ops.forEach(o => { if (typeof o === 'number') for (let i = 0; i < o; i++) t.next(); else call(o[0], o.slice(1)); });
    t.advise = seat => advise(G.viewFor(t.state, seat), minds[seat].memory, G.makeRng(`advise:${seed}:${t.state.round}:${t.state.phase}:${seat}`));
    t.factsFor = function (seat) { const v = G.viewFor(t.state, seat); return facts(v, seat, buildContext(v, minds[seat].memory)); };
    t.minds = minds;
    return t;
  }

  NS.ai = { TUNE, retune, winOdds, decide, turningPoint, createMemory, updateMemory, createTable, facts, totals, readSecrets, outlook, _: { buildContext, replyModel } };
})(typeof window !== 'undefined' ? window : globalThis);
