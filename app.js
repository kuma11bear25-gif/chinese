(() => {
  "use strict";

  const STORAGE_KEY = "zh-vocab-stats-v1";
  const CHOICE_COUNT = 4;
  // 出題の内容（単語・フレーズ・文章）、学習モード（中日・日中・リスニング）、
  // 出題モード（選択肢あり／なし）はそれぞれ別々に選ぶ
  const KIND_LABELS = { word: "単語", phrase: "フレーズ", sentence: "文章" };
  const LEARN_LABELS = { zh2ja: "中日", ja2zh: "日中", listen: "リスニング" };
  const STYLE_LABELS = { choice: "選択肢あり", self: "選択肢なし" };

  const $ = (id) => document.getElementById(id);

  // ---------- データ ----------
  // レベル定義（初級のキーは以前の保存データと互換を保つため接頭辞なし）
  // レベル = HSK1〜6級
  const LEVELS = {};
  for (const lv of Object.keys(HSK_WORDS)) LEVELS[lv] = { label: `HSK${lv}級` };
  // 語数の少ない品詞（代詞・数詞量詞・介詞・接続詞）は「その他」にまとめて表示する
  // （保存データのキーは元の品詞のまま）
  const MERGED_INTO_OTHER = ["pronoun", "numeral", "preposition", "conjunction"];
  const groupOf = (cat) => (MERGED_INTO_OTHER.includes(cat) ? "other" : cat);
  const CATS = Object.keys(CATEGORY_LABELS).filter((cat) => !MERGED_INTO_OTHER.includes(cat));
  // 全単語を {level, cat, zh, py, ja, key} に展開
  const ALL = [];
  for (const [level, cats] of Object.entries(HSK_WORDS)) {
    for (const [cat, list] of Object.entries(cats)) {
      for (const [zh, py, ja] of list) {
        ALL.push({ level, cat, zh, py, ja, key: `hsk${level}:${cat}:${zh}` });
      }
    }
  }
  // cat は品詞のほか、"weak"（苦手＝前回不正解）・"new"（未学習＝未回答）も指定できる
  // フレーズは groups（使っている単語の品詞の集合）で、単語は自分の品詞で判定する
  const inCat = (w, cat) =>
    cat === "all" ? true
      : cat === "weak" ? isWeak(w)
      : cat === "new" ? statOf(w).a === 0
      : w.groups ? w.groups.has(cat)
      : groupOf(w.cat) === cat;
  const wordsOf = (level, cat) => ALL.filter((w) => w.level === level && inCat(w, cat));
  // フレーズの聞き取り問題（2〜3語の言い回し）
  const PHRS = [];
  const DECOYS = []; // 発音の似たダミー選択肢（出題はされない）
  for (const [level, list] of Object.entries(HSK_PHRASES)) {
    list.forEach(([zh, py, ja, point, decoys = []], i) => {
      const key = `phr${level}:${i}`;
      const ds = decoys.map(([dzh, dpy, dja], j) => ({ level, cat: "decoy", zh: dzh, py: dpy, ja: dja, key: `${key}:d${j}` }));
      DECOYS.push(...ds);
      PHRS.push({ level, cat: "phrase", zh, py, ja, point, decoys: ds, key });
    });
  }
  // フレーズの品詞：「使っている単語」のうち、そのフレーズと同じ級の単語の品詞をすべて付ける
  // （同じ級の単語が2つあれば両方の品詞に入る）。同じ級の単語を使っていないフレーズは「その他」
  (() => {
    const byLevel = {};
    for (const w of ALL) {
      const m = (byLevel[w.level] = byLevel[w.level] || new Map());
      if (!m.has(w.zh)) m.set(w.zh, new Set());
      m.get(w.zh).add(groupOf(w.cat));
    }
    for (const p of PHRS) {
      const m = byLevel[p.level] || new Map();
      const groups = new Set();
      for (const part of p.point.split("＋")) m.get(part)?.forEach((g) => groups.add(g));
      if (groups.size === 0) groups.add("other");
      p.groups = groups;
    }
  })();
  const phrasesOf = (level, cat = "all") => PHRS.filter((w) => w.level === level && inCat(w, cat));
  // 文章の聞き取り問題（選択肢なしのみ）。以前の文章問題（sent…）と記録が混ざらないよう stc… を使う
  // 3〜5級は文章を作り直したので、以前の正解回数と混ざらないよう記録のキーを変える
  const STC_KEY_PREFIX = { 1: "stc1v2", 2: "stc2v2", 3: "stc3v2", 4: "stc4v3", 5: "stc5v2", 6: "stc6v2" };
  const STCS = [];
  for (const [level, list] of Object.entries(HSK_SENTENCES)) {
    list.forEach(([zh, py, ja, point], i) => {
      STCS.push({ level, cat: "sentence", zh, py, ja, point, key: `${STC_KEY_PREFIX[level] || `stc${level}`}:${i}` });
    });
  }
  const sentencesOf = (level) => STCS.filter((w) => w.level === level);
  // 問題の種類（単語・フレーズ・文章）は問題そのものから決める
  const qKind = (q) => (q.cat === "phrase" ? "phrase" : q.cat === "sentence" ? "sentence" : "word");
  // 文章は常に選択肢なし
  const qStyle = (q) => (qKind(q) === "sentence" ? "self" : quiz.style);

  const BY_KEY = new Map([...ALL, ...PHRS, ...DECOYS, ...STCS].map((w) => [w.key, w]));

  // ---------- 正解回数の保存 ----------
  let stats = {};
  try {
    stats = JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
  } catch (_) {
    stats = {};
  }
  const saveStats = () => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stats));
    } catch (_) { /* 保存できない環境では無視 */ }
  };
  // 旧形式（初級/上級時代）のキー「品詞:漢字」「adv:品詞:漢字」を、同じ漢字のHSK単語へ引き継ぐ
  (() => {
    const byZh = new Map(ALL.map((w) => [w.zh, w]));
    let changed = false;
    for (const oldKey of Object.keys(stats)) {
      // 作り直す前の文章の記録は消す
      if (/^(stc[1-6]|stc4v2):/.test(oldKey)) { delete stats[oldKey]; changed = true; continue; }
      if (/^(hsk|sent|phr|stc)/.test(oldKey)) continue;
      const zh = oldKey.split(":").pop();
      const w = byZh.get(zh);
      if (w) {
        const cur = stats[w.key] || { c: 0, a: 0 };
        stats[w.key] = { c: cur.c + stats[oldKey].c, a: cur.a + stats[oldKey].a };
      }
      delete stats[oldKey];
      changed = true;
    }
    if (changed) saveStats();
  })();
  const statOf = (w) => stats[w.key] || { c: 0, a: 0 };
  // 苦手：前回の回答が不正解（前回の正誤を記録する前のデータは、一度も正解していなければ苦手とみなす）
  const isWeak = (w) => {
    const s = statOf(w);
    if (s.a === 0) return false;
    return s.l !== undefined ? !s.l : s.c === 0;
  };
  // l＝前回正解したか、r＝連続正解回数
  // ---------- 今日の学習（1日の回答数・正解数と目標） ----------
  // 日付が変わったら0から数え直す。記録と目標はこの端末に保存する
  const DAILY_KEY = "zh-vocab-daily";
  const GOAL_KEY = "zh-vocab-daily-goal";
  const today = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  let daily = { date: today(), a: 0, c: 0 };
  try {
    const saved = JSON.parse(localStorage.getItem(DAILY_KEY));
    if (saved && saved.date === today()) daily = saved;
  } catch (_) { /* 無視 */ }
  const dailyGoal = () => Number($("dailyGoal").value);
  // 日ごとの記録（カレンダー用）：{ "2026-12-09": { a: 回答数, c: 正解数, g: その日の目標 } }
  const HISTORY_KEY = "zh-vocab-history";
  let history = {};
  try { history = JSON.parse(localStorage.getItem(HISTORY_KEY)) || {}; } catch (_) { history = {}; }
  const saveHistory = () => {
    history[daily.date] = { a: daily.a, c: daily.c, g: dailyGoal() };
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(history)); } catch (_) { /* 無視 */ }
  };
  const CHECK_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const renderDaily = () => {
    if (daily.date !== today()) daily = { date: today(), a: 0, c: 0 };
    // メニューの「本日の目標」カード（円グラフ＝目標に対する回答数の割合）
    const pct = Math.min(100, Math.round((daily.a / dailyGoal()) * 100));
    $("todayAnswered").textContent = daily.a;
    $("todayGoal").textContent = dailyGoal();
    $("todayCorrect").textContent = daily.c;
    // 目標達成：円グラフの中をチェックに、「あと○問」を緑の「✓ 達成」バッジにする
    const achieved = daily.a >= dailyGoal();
    if (achieved) {
      $("todayRemain").innerHTML = `<span class="done-pill">${CHECK_SVG}達成</span>`;
      $("ringPct").innerHTML = CHECK_SVG.replace(/width="\d+" height="\d+"/, 'width="36" height="36"');
    } else {
      $("todayRemain").textContent = `あと${dailyGoal() - daily.a}問`;
      $("ringPct").textContent = `${pct}%`;
    }
    const circ = 2 * Math.PI * 42;
    $("ringFill").style.strokeDasharray = `${(circ * pct) / 100} ${circ}`;
    $("ringFill").style.opacity = pct === 0 ? "0" : "1";
    $("todayCard").classList.toggle("achieved", daily.a >= dailyGoal());
    const done = daily.a >= dailyGoal();
  };
  const addDaily = (da, dc) => {
    if (daily.date !== today()) daily = { date: today(), a: 0, c: 0 };
    daily.a += da;
    daily.c = Math.max(0, daily.c + dc);
    try { localStorage.setItem(DAILY_KEY, JSON.stringify(daily)); } catch (_) { /* 無視 */ }
    saveHistory();
    renderDaily();
    if (!$("calPanel").classList.contains("hidden")) renderCalendar();
  };

  // ---------- 学習カレンダー ----------
  const dateKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  let calMonth = new Date(); // 表示中の月
  calMonth.setDate(1);
  let calSelected = null;
  const dayState = (key) => {
    const h = history[key];
    if (!h || h.a === 0) return "";
    return h.a >= (h.g || dailyGoal()) ? "done" : "some";
  };
  // 今日（未達成なら昨日）からさかのぼって、目標を達成した日が何日続いているか
  const streak = () => {
    const d = new Date();
    if (dayState(dateKey(d)) !== "done") d.setDate(d.getDate() - 1);
    let n = 0;
    while (dayState(dateKey(d)) === "done") { n++; d.setDate(d.getDate() - 1); }
    return n;
  };
  const showDayDetail = (key) => {
    const [y, m, d] = key.split("-").map(Number);
    const h = history[key];
    $("calDetail").textContent = h && h.a
      ? `${m}月${d}日：回答 ${h.a}問・正解 ${h.c}問（目標 ${h.g || dailyGoal()}問${h.a >= (h.g || dailyGoal()) ? "・達成✓" : ""}）`
      : `${m}月${d}日：学習なし`;
  };
  const renderCalendar = () => {
    const y = calMonth.getFullYear(), m = calMonth.getMonth();
    $("calTitle").textContent = `${y}年${m + 1}月`;
    const s = streak();
    const studied = Object.keys(history).filter((k) => k.startsWith(`${y}-${String(m + 1).padStart(2, "0")}`) && history[k].a > 0).length;
    $("calStreak").textContent = `連続達成 ${s}日　・　この月の学習 ${studied}日`;
    const grid = $("calGrid");
    grid.innerHTML = "";
    const first = new Date(y, m, 1).getDay();
    const days = new Date(y, m + 1, 0).getDate();
    for (let i = 0; i < first; i++) grid.appendChild(el("span"));
    const todayKey = today();
    for (let d = 1; d <= days; d++) {
      const key = dateKey(new Date(y, m, d));
      const b = el("button", `cal-day ${dayState(key)}${key === todayKey ? " today" : ""}${key === calSelected ? " selected" : ""}`, String(d));
      b.addEventListener("click", () => { calSelected = key; renderCalendar(); });
      grid.appendChild(b);
    }
    showDayDetail(calSelected || todayKey);
    // 未来の月へは進めない
    const now = new Date();
    $("calNext").disabled = y > now.getFullYear() || (y === now.getFullYear() && m >= now.getMonth());
  };

  const record = (w, correct) => {
    addDaily(1, correct ? 1 : 0);
    const s = statOf(w);
    s.a += 1;
    if (correct) s.c += 1;
    s.l = correct;
    s.r = correct ? (s.r || 0) + 1 : 0;
    if (!correct) s.t = Date.now(); // 最後に間違えた時刻（「最近まちがえた単語」用）
    stats[w.key] = s;
    saveStats();
  };

  // ---------- 音声 ----------
  // 読み上げ音声：常に普通话（中国大陸 zh-CN）の音声を使う。
  // 台湾華語（zh-TW）は 成绩 を chéngjī と読むなど読み方が異なり、香港（zh-HK）は広東語になるため使わない。
  // iPhone の「高音質（enhanced/premium）」の声は一覧に出ていても未ダウンロードだと
  // 無音になることがあるため、標準の声を優先する。
  let zhVoice = null;
  const isMainland = (v) => /^(zh|cmn)([-_]hans)?[-_]cn/i.test(v.lang) || /普通话|中国大陆/i.test(v.name);
  const pickVoice = () => {
    if (!("speechSynthesis" in window)) return;
    const mainland = speechSynthesis.getVoices().filter(isMainland);
    const rank = (v) => (/enhanced|premium/i.test(v.voiceURI) ? 1 : 0) + (v.localService === false ? 2 : 0);
    mainland.sort((a, b) => rank(a) - rank(b));
    zhVoice = mainland[0] || null;
    // 以前の版で保存した音声の選択は使わない
    try { localStorage.removeItem("zh-vocab-voice"); } catch (_) { /* 無視 */ }
    $("voiceWarn").classList.toggle("hidden", mainland.length > 0 || speechSynthesis.getVoices().length === 0);
  };
  // 1文字の多音字は、文脈がないと音声合成が別の読みを選んでしまう
  // （例：长 を zhǎng、教 を jiào と読む）。読み上げのときだけ、
  // 同じ発音で読みが1つしかない漢字に置き換える（画面の表示は変えない）。
  const SPEAK_AS = {
    长: "常", // cháng
    教: "交", // jiāo
    弹: "谈", // tán
    脏: "赃", // zāng
    倒: "导", // dǎo
    铺: "扑", // pū
    挨: "癌", // ái
    盛: "成", // chéng
    颇: "坡", // pō
    数: "鼠", // shǔ
    幢: "撞", // zhuàng
  };
  // 端末の音声が読み間違える単語は、読み上げのときだけ同じ発音の字に置き換える（表示は変えない）
  const SPEAK_FIX = [
    ["成绩", "成计"], // chéngjì（jī と読まれることがある）
    ["系领带", "记领带"], // jì（xì と読まれることがある）
  ];
  // iPhone・iPad では声を指定せず、言語（zh-CN）だけ指定して端末の普通话の声に任せる
  // （一覧に出ていても使えない声を指定すると無音になるため）
  const IS_IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const speakNow = (say, rate, voice) => {
    const u = new SpeechSynthesisUtterance(say);
    u.lang = "zh-CN";
    if (voice) u.voice = voice;
    u.rate = rate;
    // 声を指定して読み上げが始まらないときは、声を指定せずに読み直す
    if (voice) {
      let started = false;
      u.onstart = () => { started = true; };
      const retry = () => { if (!started) { started = true; speechSynthesis.cancel(); speakNow(say, rate, null); } };
      u.onerror = retry;
      setTimeout(retry, 1500);
    }
    speechSynthesis.speak(u);
  };
  const speak = (text, rate = 0.85) => {
    if (!("speechSynthesis" in window)) {
      alert("このブラウザは音声読み上げに対応していません。");
      return;
    }
    let say = SPEAK_AS[text] || text;
    for (const [from, to] of SPEAK_FIX) say = say.split(from).join(to);
    const voice = IS_IOS ? null : zhVoice;
    // 読み上げ中に cancel してすぐ speak すると、iPhone で新しい読み上げが消えることがあるので少し待つ
    if (speechSynthesis.speaking || speechSynthesis.pending) {
      speechSynthesis.cancel();
      setTimeout(() => speakNow(say, rate, voice), 60);
    } else {
      speechSynthesis.resume();
      speakNow(say, rate, voice);
    }
  };

  // ---------- ユーティリティ ----------
  const shuffle = (arr) => {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };

  // 一覧・解説の小さな再生ボタン（線のスピーカーアイコン）
  const SPEAKER_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor"/><path d="M15.5 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11"/></svg>';
  const playButton = () => {
    const b = el("button", "play");
    b.innerHTML = SPEAKER_SVG;
    b.setAttribute("aria-label", "音声を再生");
    return b;
  };

  // ---------- 画面切り替え ----------
  const SCREENS = ["menu", "setup", "quiz", "result", "list"];
  const show = (name) => {
    SCREENS.forEach((s) => $(s).classList.toggle("hidden", s !== name));
    // メニューでは戻るボタンを隠す（タイトルを中央に保つため場所は残す）
    $("homeBtn").classList.toggle("invisible", name === "menu");
    // メニューではタイトル帯と上部の今日の記録を出さず、画面内の「本日の目標」カードで見せる
    document.body.classList.toggle("on-home", name === "menu");
    // 問題画面・一覧画面では「本日の目標」カードを出さない
    $("daily").classList.toggle("hidden", name === "quiz" || name === "list");
    // 問題中・結果画面からは学習モードを選ぶ画面へ、それ以外は最初のメニューへ戻る
    $("homeBtn").setAttribute("aria-label", name === "quiz" || name === "result" ? "学習モードへ戻る" : "メニューへ戻る");
    if (name === "menu") renderMenu();
    if (name === "setup") renderSetup();
    window.scrollTo(0, 0);
  };

  // ---------- メニュー ----------
  // 品詞のあとに「苦手」「未学習」を並べる（3列×3段に収まる）
  const categoryKeys = ["all", ...CATS, "weak", "new"];
  const catLabel = (cat) => ({ all: "すべて", weak: "苦手", new: "未学習" }[cat] || CATEGORY_LABELS[cat]);

  // 1枚目：級
  const renderMenu = () => {
    const level = selected("level");
    $("startLabel").textContent = `${LEVELS[level].label}をはじめる`;
    renderDaily();
    // 最近まちがえた単語（前回不正解の単語を、間違えた時刻の新しい順に3つ）
    const recent = recentMissed(3);
    $("recentBox").classList.toggle("hidden", recent.length === 0);
    const box = $("recentList");
    box.innerHTML = "";
    for (const w of recent) {
      const b = el("button", "recent-card");
      b.append(el("span", "recent-zh", w.zh), el("span", "recent-py", w.py));
      b.title = w.ja;
      b.addEventListener("click", () => speak(w.zh));
      box.appendChild(b);
    }
  };
  const recentMissed = (n) =>
    ALL.filter((w) => isWeak(w) && statOf(w).t)
      .sort((a, b) => statOf(b).t - statOf(a).t)
      .slice(0, n);

  // 2枚目：問題タイプ・学習モード・出題モード・品詞・問題数
  let styleBeforeSentence = "choice";
  const renderSetup = () => {
    const level = selected("level");
    const kind = selected("kind");
    $("setupTitle").textContent = LEVELS[level].label;
    $("kindWord").textContent = `問題数：${wordsOf(level, "all").length}`;
    $("kindPhrase").textContent = `問題数：${phrasesOf(level).length}`;
    $("kindSentence").textContent = `問題数：${sentencesOf(level).length}`;
    // 品詞は単語・フレーズのとき。その級に問題がある品詞だけを表示
    $("categoryBlock").classList.toggle("hidden", kind === "sentence");
    const itemsOf = kind === "phrase" ? phrasesOf : wordsOf;
    const unit = kind === "phrase" ? "問" : "語";
    const box = $("categoryList");
    // 苦手・未学習は0語でも表示する（品詞はその級に単語があるものだけ）
    const cats = categoryKeys.filter((cat) => cat === "weak" || cat === "new" || itemsOf(level, cat).length > 0);
    let checked = box.querySelector("input:checked")?.value;
    if (!cats.includes(checked)) checked = "all";
    box.innerHTML = "";
    for (const cat of cats) {
      const words = itemsOf(level, cat);
      const mastered = words.filter((w) => statOf(w).c > 0).length;
      const label = el("label", "option");
      const input = el("input");
      input.type = "radio";
      input.name = "category";
      input.value = cat;
      input.checked = cat === checked;
      const span = el("span", null, catLabel(cat));
      span.appendChild(el("small", null, cat === "weak" || cat === "new" ? `${words.length}${unit}` : `${words.length}${unit}\n正解済 ${mastered}`));
      label.append(input, span);
      box.appendChild(label);
    }
    // 文章は「選択肢なし」だけ：選択肢ありを選べないようにする
    // （単語・フレーズに戻ったときは、それまで選んでいた方に戻す）
    const choiceInput = document.querySelector('input[name="style"][value="choice"]');
    const selfInput = document.querySelector('input[name="style"][value="self"]');
    if (kind === "sentence" && !choiceInput.disabled) {
      styleBeforeSentence = selected("style");
      selfInput.checked = true;
    } else if (kind !== "sentence" && choiceInput.disabled) {
      (styleBeforeSentence === "self" ? selfInput : choiceInput).checked = true;
    }
    choiceInput.disabled = kind === "sentence";
    $("styleNote").classList.toggle("hidden", kind !== "sentence");
    renderPoolNote();
  };

  const selected = (name) => document.querySelector(`input[name="${name}"]:checked`).value;

  // ---------- クイズ ----------
  let quiz = null; // {kind, learn, style, cat, questions, index, correct, missed, answered}

  const startQuiz = (questions, settings) => {
    if (questions.length === 0) return;
    quiz = { ...settings, settings, questions, index: 0, correct: 0, missed: [], answered: false };
    show("quiz");
    renderQuestion();
  };

  // 「正解N回以上の問題は出さない」設定（0＝制限なし）。設定はこの端末に保存する
  const HIDE_KEY = "zh-vocab-hide-after";
  const hideAfter = () => Number($("hideAfter").value);
  const isEligible = (w) => hideAfter() === 0 || statOf(w).c < hideAfter();
  // メニューで選んでいる級・モード・品詞の出題候補（正解回数で除外する前）
  const menuCandidates = () => {
    const level = selected("level");
    if (selected("kind") === "sentence") return sentencesOf(level);
    const cat = document.querySelector('input[name="category"]:checked')?.value || "all";
    return selected("kind") === "phrase" ? phrasesOf(level, cat) : wordsOf(level, cat);
  };
  // 詳細設定の見出しに、今の設定を短く表示する
  const renderAdvSummary = () => {
    const parts = [];
    if ($("weakFirst").checked) parts.push("少ない順");
    if (hideAfter() > 0) parts.push(`${hideAfter()}回以上は出さない`);
    $("advSummary").textContent = parts.length ? parts.join("・") : "なし";
  };
  const renderPoolNote = () => {
    renderAdvSummary();
    const all = menuCandidates();
    const n = hideAfter();
    $("poolNote").textContent = n === 0
      ? ""
      : `出題できる問題：${all.filter(isEligible).length} / ${all.length}（正解${n}回以上の${all.length - all.filter(isEligible).length}問を除外）`;
  };

  const startFromMenu = () => {
    const level = selected("level");
    const kind = selected("kind");
    const cat = kind === "sentence" ? "all" : selected("category");
    const learn = selected("learn");
    const count = Number(selected("count"));
    const style = kind === "sentence" ? "self" : selected("style");
    const source = kind === "phrase" ? phrasesOf(level, cat) : kind === "sentence" ? sentencesOf(level) : wordsOf(level, cat);
    if (source.length === 0) {
      alert(`${cat === "weak" ? "苦手な" : "未学習の"}${KIND_LABELS[kind]}はありません。`);
      return;
    }
    let pool = shuffle(source.filter(isEligible));
    if (pool.length === 0) {
      alert(`正解${hideAfter()}回以上の問題を除くと、出題できる問題がありません。\n「制限なし」にするか、回数を増やしてください。`);
      return;
    }
    if ($("weakFirst").checked) {
      // 正解回数が少ない順（同数はランダムのまま）
      pool.sort((a, b) => statOf(a).c - statOf(b).c);
    }
    if (count > 0) pool = pool.slice(0, count);
    startQuiz(shuffle(pool), { kind, learn, style, cat });
  };

  // ---------- 発音の近さ ----------
  const TONE_MAP = {
    ā: ["a", 1], á: ["a", 2], ǎ: ["a", 3], à: ["a", 4],
    ē: ["e", 1], é: ["e", 2], ě: ["e", 3], è: ["e", 4],
    ī: ["i", 1], í: ["i", 2], ǐ: ["i", 3], ì: ["i", 4],
    ō: ["o", 1], ó: ["o", 2], ǒ: ["o", 3], ò: ["o", 4],
    ū: ["u", 1], ú: ["u", 2], ǔ: ["u", 3], ù: ["u", 4],
    ǖ: ["v", 1], ǘ: ["v", 2], ǚ: ["v", 3], ǜ: ["v", 4], ü: ["v", 0],
  };
  // ピンインを「声調なしの綴り」と「声調の並び」に分解（結果はキャッシュ）
  const phonCache = new Map();
  const phonetic = (w) => {
    if (phonCache.has(w.key)) return phonCache.get(w.key);
    let plain = "";
    const tones = [];
    for (const ch of w.py.toLowerCase().replace(/['’\s]/g, "")) {
      const t = TONE_MAP[ch];
      if (t) {
        plain += t[0];
        if (t[1]) tones.push(t[1]);
      } else {
        plain += ch;
      }
    }
    // 聞き間違えやすい音をまとめた綴り（zh/z, ch/c, sh/s, -ng/-n, l/n）
    const loose = plain
      .replace(/zh/g, "z").replace(/ch/g, "c").replace(/sh/g, "s")
      .replace(/ng/g, "n").replace(/l/g, "n");
    const r = { plain, loose, tones: tones.join("") };
    phonCache.set(w.key, r);
    return r;
  };
  const editDistance = (a, b) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        d[i][j] = Math.min(
          d[i - 1][j] + 1,
          d[i][j - 1] + 1,
          d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
        );
      }
    }
    return d[a.length][b.length];
  };
  // 小さいほど発音が近い
  const soundDistance = (a, b) => {
    const pa = phonetic(a);
    const pb = phonetic(b);
    return (
      editDistance(pa.loose, pb.loose) * 3 +
      editDistance(pa.plain, pb.plain) * 2 +
      editDistance(pa.tones, pb.tones) +
      Math.abs([...a.zh].length - [...b.zh].length) * 2
    );
  };
  const samePronunciation = (a, b) => {
    const pa = phonetic(a);
    const pb = phonetic(b);
    return pa.plain === pb.plain && pa.tones === pb.tones;
  };

  // 中日・日中では、字の重なる語ほど見た目で紛らわしいので近いものとして扱う
  const lookDistance = (a, b) => {
    const shared = new Set([...a.zh].filter((ch) => b.zh.includes(ch))).size;
    return soundDistance(a, b) - shared * 8;
  };

  const makeChoices = (answer, kind, learn) => {
    const dist = learn === "listen" ? soundDistance : lookDistance;
    const picks = [answer];
    if (kind === "phrase") {
      // フレーズごとに用意した「発音の似たダミー」を優先して使う。
      // 足りない分は、発音の近い別のフレーズ（他の問題のフレーズとそのダミー）から補う。
      // 正解フレーズの一部になっている語（例：很漂亮 に対する 漂亮）は紛らわしいので除外する。
      const ok = (w) =>
        !picks.some((p) => p.key === w.key || p.ja === w.ja || p.zh === w.zh || samePronunciation(p, w)) &&
        !answer.zh.includes(w.zh) && !w.zh.includes(answer.zh);
      for (const w of shuffle(answer.decoys)) {
        if (picks.length >= CHOICE_COUNT) break;
        if (ok(w)) picks.push(w);
      }
      if (picks.length < CHOICE_COUNT) {
        const ranked = [...PHRS, ...DECOYS]
          .map((w) => ({ w, d: dist(answer, w) }))
          .sort((x, y) => x.d - y.d)
          .map((x) => x.w);
        const top = shuffle(ranked.slice(0, 8));
        for (const w of [...top, ...ranked]) {
          if (picks.length >= CHOICE_COUNT) break;
          if (ok(w)) picks.push(w);
        }
      }
      return shuffle(picks);
    }
    // 単語の聞き取り：正解と同じ品詞（全級）の中から、発音の近いものを上位から少しランダムに選ぶ
    // （品詞が違うと意味の形で見分けられてしまうため。足りない場合のみ他の品詞から補う）
    const usable = (w) =>
      !picks.some((p) => p.ja === w.ja || p.zh === w.zh || samePronunciation(p, w));
    const group = groupOf(answer.cat);
    const ranked = shuffle(ALL)
      .filter((w) => w.key !== answer.key && groupOf(w.cat) === group)
      .map((w) => ({ w, d: dist(answer, w) }))
      .sort((x, y) => x.d - y.d);
    const top = shuffle(ranked.slice(0, (CHOICE_COUNT - 1) * 2).map((x) => x.w));
    const others = ALL.filter((w) => groupOf(w.cat) !== group)
      .map((w) => ({ w, d: dist(answer, w) }))
      .sort((x, y) => x.d - y.d)
      .map((x) => x.w);
    for (const w of [...top, ...ranked.map((x) => x.w), ...others]) {
      if (picks.length >= CHOICE_COUNT) break;
      if (usable(w)) picks.push(w);
    }
    return shuffle(picks);
  };

  // 問題文の表示：中日＝中国語、日中＝意味、リスニング＝伏せて音声だけ
  const setPrompt = (q) => {
    const qEl = $("question");
    qEl.classList.remove("sentence", "ja");
    if (quiz.learn === "ja2zh") {
      qEl.textContent = q.ja;
      qEl.classList.add("ja");
    } else if (quiz.learn === "zh2ja") {
      qEl.textContent = q.zh;
      qEl.classList.toggle("sentence", qKind(q) === "sentence");
    } else {
      qEl.textContent = "？";
    }
  };
  // 回答後：漢字・ピンイン・意味をまとめて表示し、音声も流す
  const revealAnswer = (q) => {
    renderExamples(q);
    $("question").textContent = q.zh;
    $("question").classList.remove("ja");
    // 文章は長いので文字を小さめにし、ピンインと意味は改行して表示
    $("question").classList.toggle("sentence", qKind(q) === "sentence");
    $("pinyin").textContent = qKind(q) === "sentence" ? `${q.py}\n${q.ja}` : `${q.py}　${q.ja}`;
    $("speakBtn").classList.remove("hidden");
    $("slowBtn").classList.remove("hidden");
    if (quiz.learn !== "listen") speak(q.zh);
  };

  // 進捗バー：答え終わった問題の割合
  const updateBar = () => {
    const done = quiz.index + (quiz.answered ? 1 : 0);
    $("qbarFill").style.width = `${(done / quiz.questions.length) * 100}%`;
  };

  // ---------- 単語の解説：その単語を使ったフレーズ例・文章例 ----------
  // フレーズは「使っている単語」に含まれるものを優先。2文字以上の単語は中国語の一致でも探す
  //（1文字の単語は「会」→「会议」のような誤りが出やすいので一致検索はしない）。
  // 文章は、見つかったフレーズを含むものを優先し、次に単語そのものを含むもの。
  // 同じ級のものを先に、次に近い級の順で並べる。
  const EXAMPLE_COUNT = 2;
  const byLevelNear = (lv) => (a, b) => Math.abs(a.level - lv) - Math.abs(b.level - lv) || a.level - b.level;
  const examplesOf = (w) => {
    const near = byLevelNear(Number(w.level));
    const pointHas = (p) => p.point.split("＋").includes(w.zh);
    const textHas = (x) => [...w.zh].length >= 2 && x.zh.includes(w.zh);
    const phrases = PHRS.filter((p) => pointHas(p) || textHas(p))
      .sort((a, b) => (pointHas(b) - pointHas(a)) || near(a, b))
      .slice(0, EXAMPLE_COUNT);
    const using = PHRS.filter(pointHas); // この単語を「使っている単語」に持つフレーズ
    const viaPhrase = (s) => using.some((p) => p.level === s.level && s.zh.includes(p.zh));
    const sentences = STCS.filter((s) => viaPhrase(s) || textHas(s))
      .sort((a, b) => (viaPhrase(b) - viaPhrase(a)) || near(a, b))
      .slice(0, EXAMPLE_COUNT);
    return { phrases, sentences };
  };
  // フレーズの解説：「使っている単語」を単語リストから引く（同じ級を優先、なければ下の級から）。
  // 文章例は、そのフレーズを含む文章（同じ級を優先）
  const phraseExamplesOf = (p) => {
    const near = byLevelNear(Number(p.level));
    const words = [];
    for (const part of p.point.split("＋")) {
      const hit = ALL.filter((w) => w.zh === part).sort(near)[0];
      if (hit && !words.includes(hit)) words.push(hit);
    }
    const sentences = STCS.filter((s) => s.zh.includes(p.zh)).sort(near).slice(0, EXAMPLE_COUNT);
    return { phrases: words, sentences };
  };
  // 文章の解説：使っているフレーズ（文章の point）と、文中の同じ級の単語。
  // 単語はその級までの単語で最長一致して区切る（上の級の語で区切ると「三个人」→「个人」のような誤りが出る）。
  // 「的・了・我」のような1級の基本語は、1・2級の文章では出さない
  const BASIC_WORDS = new Set("的 了 吗 呢 是 不 很 都 我 你 他 她 我们 在 和 有 这 那 个 一 二 三 四 五 六 七 八 九 十 没 太 会 能 想 去 来 好 大 小 多 少 点 些 吧 也 就 还 要 着 得 两 它 您 每 给 让".split(" "));
  const SENTENCE_WORD_COUNT = 6;
  const dictUpTo = {};
  const dictOf = (lv) => {
    if (dictUpTo[lv]) return dictUpTo[lv];
    const m = new Map();
    for (const w of ALL) {
      if (Number(w.level) > lv) continue;
      const cur = m.get(w.zh);
      if (!cur || Number(w.level) < Number(cur.level)) m.set(w.zh, w);
    }
    const maxLen = Math.max(...[...m.keys()].map((k) => k.length));
    return (dictUpTo[lv] = { m, maxLen });
  };
  const sentenceExamplesOf = (s) => {
    const lv = Number(s.level);
    const phrases = [];
    for (const part of s.point.split("／")) {
      const hit = PHRS.filter((p) => p.zh === part).sort(byLevelNear(lv))[0];
      if (hit && !phrases.includes(hit)) phrases.push(hit);
    }
    const { m, maxLen } = dictOf(lv);
    const words = [];
    const text = s.zh;
    for (let i = 0; i < text.length;) {
      let hit = null;
      for (let k = Math.min(maxLen, text.length - i); k >= 1; k--) {
        const w = m.get(text.substr(i, k));
        if (w) { hit = w; break; }
      }
      if (!hit) { i++; continue; }
      i += hit.zh.length;
      if (Number(hit.level) !== lv || words.includes(hit)) continue;
      if (lv <= 2 && BASIC_WORDS.has(hit.zh)) continue;
      words.push(hit);
    }
    return { phrases, words: words.slice(0, SENTENCE_WORD_COUNT) };
  };
  const renderExamples = (q) => {
    const box = $("examples");
    box.innerHTML = "";
    const kind = qKind(q);
    // 単語：フレーズ例・文章例／フレーズ：使っている単語の解説・文章例／文章：使っているフレーズ・単語
    const { phrases, sentences } = kind === "phrase" ? phraseExamplesOf(q)
      : kind === "sentence" ? (({ phrases: p, words }) => ({ phrases: p, sentences: words }))(sentenceExamplesOf(q))
      : examplesOf(q);
    if (phrases.length + sentences.length === 0) return;
    const section = (title, items) => {
      if (items.length === 0) return;
      box.appendChild(el("h3", "examples-title", title));
      for (const x of items) {
        const row = el("div", "example");
        const play = playButton();
        play.title = "音声を再生";
        play.addEventListener("click", () => speak(x.zh));
        const text = el("div", "example-text");
        text.append(el("span", "example-zh", x.zh), el("span", "example-py", x.py), el("span", "example-ja", `${x.ja}（HSK${x.level}級）`));
        row.append(play, text);
        box.appendChild(row);
      }
    };
    if (kind === "sentence") {
      section("使っているフレーズ", phrases);
      section(`使っている単語（HSK${q.level}級）`, sentences);
    } else {
      section(kind === "phrase" ? "使っている単語" : "フレーズ例", phrases);
      section("文章例", sentences);
    }
    box.classList.remove("hidden");
  };

  const renderQuestion = () => {
    const q = quiz.questions[quiz.index];
    const kind = qKind(q);
    const style = qStyle(q);
    quiz.answered = false;

    // 「1 / 10」が途中で折り返されないよう、番号部分は改行しない要素に入れる
    // 上部：進捗バーと「3 / 10」、級・問題タイプ（タップで学習モードなどの詳細を開く）、正解数
    $("quizTitle").textContent = `${LEVELS[q.level].label}・${KIND_LABELS[kind]}`;
    const detail = [LEARN_LABELS[quiz.learn], STYLE_LABELS[style]];
    if (kind !== "sentence") detail.push(`品詞：${catLabel(quiz.cat)}`);
    $("quizDetail").textContent = detail.join("・");
    $("progressNum").textContent = `${quiz.index + 1} / ${quiz.questions.length}`;
    updateBar();
    $("score").textContent = `○ 正解 ${quiz.correct}`;

    setPrompt(q);
    $("pinyin").textContent = "";
    // 音声ボタンはリスニングのときだけ最初から出す（中日・日中では答えのヒントになるため回答後に出す）
    const listen = quiz.learn === "listen";
    $("speakBtn").classList.toggle("hidden", !listen);
    $("slowBtn").classList.toggle("hidden", !listen);
    const s = statOf(q);
    $("wordStat").textContent = `この${KIND_LABELS[kind]}：正解 ${s.c}回 / 回答 ${s.a}回`;
    $("feedback").textContent = "";
    $("feedback").className = "feedback";
    $("examples").classList.add("hidden");
    $("nextBtn").classList.add("hidden");

    const box = $("choices");
    box.innerHTML = "";
    box.classList.toggle("self", style === "self");
    if (style === "self") {
      // 選択肢なし：「わかる／わからない」を自分で判定し、その後に答えを表示
      const know = el("button", "choice self-know", "○ わかる");
      know.addEventListener("click", () => revealSelf(true));
      const dunno = el("button", "choice self-dunno", "？ わからない");
      dunno.addEventListener("click", () => revealSelf(false));
      box.append(know, dunno);
      if (listen) speak(q.zh);
      return;
    }
    const zhChoice = quiz.learn === "ja2zh";
    for (const w of makeChoices(q, kind, quiz.learn)) {
      // 日中は中国語を選ぶ、それ以外は意味を選ぶ
      const b = el("button", zhChoice ? "choice zh-choice" : "choice", zhChoice ? w.zh : w.ja);
      b.dataset.key = w.key;
      b.addEventListener("click", () => answer(w, b));
      box.appendChild(b);
    }
    // 「わからない」：不正解として扱い、正解を表示する
    const unknown = el("button", "choice unknown", "？ わからない");
    unknown.addEventListener("click", () => answer(null, unknown));
    box.appendChild(unknown);

    if (listen) speak(q.zh);
  };

  const answer = (picked, btn) => {
    if (quiz.answered) return;
    quiz.answered = true;
    const q = quiz.questions[quiz.index];
    const ok = picked !== null && picked.key === q.key;
    record(q, ok);

    if (ok) {
      quiz.correct += 1;
    } else {
      quiz.missed.push(q);
      btn.classList.add(picked === null ? "chosen" : "wrong");
    }

    // 正解の表示
    $("choices").querySelectorAll(".choice").forEach((b) => {
      b.disabled = true;
      if (!b.dataset.key) return; // 「わからない」ボタン
      const w = BY_KEY.get(b.dataset.key);
      if (w.key === q.key) b.classList.add("correct");
      // 違いが分かるように、選択肢に出ていなかった情報も表示
      b.appendChild(el("span", "sub", quiz.learn === "ja2zh" ? `${w.py}  ${w.ja}` : `${w.zh}  ${w.py}`));
    });

    revealAnswer(q);
    const s = statOf(q);
    $("wordStat").textContent = (qKind(q) === "phrase"
      ? `このフレーズ：正解 ${s.c}回 / 回答 ${s.a}回`
      : `この単語：正解 ${s.c}回 / 回答 ${s.a}回`);
    $("score").textContent = `○ 正解 ${quiz.correct}`;
    updateBar();

    const fb = $("feedback");
    fb.textContent = ok ? "○ 正解！" : picked === null ? "？ わからない ― 正解を確認しましょう" : "× 不正解";
    fb.className = `feedback ${ok ? "ok" : picked === null ? "unknown" : "ng"}`;


    const next = $("nextBtn");
    next.textContent = quiz.index + 1 < quiz.questions.length ? "次へ" : "結果を見る";
    next.classList.remove("hidden");
    next.focus();
  };

  // 自己判定モード：判定を記録して答えを表示する
  const revealSelf = (knew) => {
    if (quiz.answered) return;
    quiz.answered = true;
    const q = quiz.questions[quiz.index];
    record(q, knew);
    if (knew) quiz.correct += 1;
    else quiz.missed.push(q);

    revealAnswer(q);
    const showStat = () => {
      const s = statOf(q);
      $("wordStat").textContent = (qKind(q) === "phrase"
        ? `このフレーズ：わかった ${s.c}回 / 回答 ${s.a}回`
        : qKind(q) === "sentence"
        ? `ポイント：${q.point}\nこの文章：わかった ${s.c}回 / 回答 ${s.a}回`
        : `この単語：わかった ${s.c}回 / 回答 ${s.a}回`);
      $("score").textContent = `○ 正解 ${quiz.correct}`;
    updateBar();
    };
    showStat();

    const box = $("choices");
    box.innerHTML = "";
    const fb = $("feedback");
    if (knew) {
      fb.textContent = quiz.learn === "ja2zh"
        ? "○ わかった ― 中国語が合っていたか確認しましょう"
        : "○ わかった ― 意味が合っていたか確認しましょう";
      fb.className = "feedback ok";
      // 答えを見て違っていたら、不正解に付け替えられる
      const wrong = el("button", "choice self-wrong", "× 違っていた（不正解にする）");
      wrong.addEventListener("click", () => {
        const s = statOf(q);
        s.c = Math.max(0, s.c - 1);
        addDaily(0, -1);
        s.t = Date.now();
        s.l = false;
        s.r = 0;
        stats[q.key] = s;
        saveStats();
        quiz.correct -= 1;
        quiz.missed.push(q);
        wrong.remove();
        fb.textContent = "× 違っていた ― 間違えた問題に入れました";
        fb.className = "feedback ng";
        showStat();
      });
      box.appendChild(wrong);
    } else {
      fb.textContent = "？ わからない ― 答えを確認しましょう";
      fb.className = "feedback unknown";
    }

    const next = $("nextBtn");
    next.textContent = quiz.index + 1 < quiz.questions.length ? "次へ" : "結果を見る";
    next.classList.remove("hidden");
    next.focus();
  };

  const nextQuestion = () => {
    quiz.index += 1;
    if (quiz.index < quiz.questions.length) renderQuestion();
    else showResult();
  };

  // ---------- 結果 ----------
  const renderWordItem = (w) => {
    const li = el("li");
    li.append(el("span", "zh", w.zh), el("span", "py", w.py), el("span", null, w.ja));
    return li;
  };

  const showResult = () => {
    const total = quiz.questions.length;
    const pct = Math.round((quiz.correct / total) * 100);
    $("resultScore").textContent = `${quiz.correct} / ${total}（${pct}%）`;
    const ul = $("missedList");
    ul.innerHTML = "";
    if (quiz.missed.length === 0) ul.appendChild(el("li", null, "全問正解です！"));
    quiz.missed.forEach((w) => ul.appendChild(renderWordItem(w)));
    $("retryMissedBtn").disabled = quiz.missed.length === 0;
    show("result");
  };

  // ---------- 単語一覧 ----------
  let listLevel = Object.keys(LEVELS)[0];
  let listCat = CATS[0];
  const renderList = () => {
    const tabs = $("listTabs");
    tabs.innerHTML = "";
    for (const level of Object.keys(LEVELS)) {
      const b = el("button", level === listLevel ? "active" : "", LEVELS[level].label);
      b.addEventListener("click", () => { listLevel = level; renderList(); });
      tabs.appendChild(b);
    }
    tabs.appendChild(el("span", "tab-sep"));
    // 品詞タブの最後に「フレーズ」タブを置き、フレーズ問題の一覧と正解回数も見られるようにする
    const listCats = [...CATS.filter((cat) => wordsOf(listLevel, cat).length > 0), "phrase", "sentence"];
    if (!listCats.includes(listCat)) listCat = listCats[0];
    for (const cat of listCats) {
      const label = cat === "phrase" ? "フレーズ" : cat === "sentence" ? "文章" : CATEGORY_LABELS[cat];
      const b = el("button", (cat === listCat ? "active " : "") + (cat === "phrase" || cat === "sentence" ? `tab-${cat}` : ""), label);
      b.addEventListener("click", () => { listCat = cat; renderList(); });
      tabs.appendChild(b);
    }
    const isPhrase = listCat === "phrase" || listCat === "sentence";
    const items = listCat === "phrase" ? phrasesOf(listLevel) : listCat === "sentence" ? sentencesOf(listLevel) : wordsOf(listLevel, listCat);
    const done = items.filter((w) => statOf(w).c > 0).length;
    const tabName = listCat === "phrase" ? "フレーズ" : listCat === "sentence" ? "文章" : CATEGORY_LABELS[listCat];
    $("listSummary").textContent = `${LEVELS[listLevel].label}・${tabName}：${items.length}${isPhrase ? "問" : "語"}（正解済 ${done}）`;
    const body = $("listBody");
    body.innerHTML = "";
    for (const w of items) {
      const s = statOf(w);
      const tr = el("tr");
      const play = playButton();
      play.title = "音声を再生";
      play.addEventListener("click", () => speak(w.zh));
      const tdPlay = el("td");
      tdPlay.appendChild(play);
      tr.append(
        el("td", isPhrase ? "zh phrase" : "zh", w.zh),
        el("td", null, w.py),
        el("td", null, w.ja),
        el("td", "num", String(s.c)),
        el("td", "num", String(s.a)),
        tdPlay
      );
      body.appendChild(tr);
    }
  };

  // ---------- イベント ----------
  $("startBtn").addEventListener("click", startFromMenu);
  try {
    const saved = localStorage.getItem(HIDE_KEY);
    if (saved !== null && [...$("hideAfter").options].some((o) => o.value === saved)) $("hideAfter").value = saved;
  } catch (_) { /* 保存できない環境では既定値のまま */ }
  const WEAK_FIRST_KEY = "zh-vocab-weak-first";
  try { $("weakFirst").checked = localStorage.getItem(WEAK_FIRST_KEY) === "1"; } catch (_) { /* 無視 */ }
  $("weakFirst").addEventListener("change", () => {
    try { localStorage.setItem(WEAK_FIRST_KEY, $("weakFirst").checked ? "1" : "0"); } catch (_) { /* 無視 */ }
    renderAdvSummary();
  });
  $("hideAfter").addEventListener("change", () => {
    try { localStorage.setItem(HIDE_KEY, $("hideAfter").value); } catch (_) { /* 無視 */ }
    renderPoolNote();
  });
  $("categoryList").addEventListener("change", renderPoolNote);
  // HSK級の選択肢を生成
  Object.entries(LEVELS).forEach(([lv, { label }], i) => {
    const wrap = el("label", "option");
    const input = el("input");
    input.type = "radio";
    input.name = "level";
    input.value = lv;
    input.checked = i === 0;
    input.addEventListener("change", renderMenu);
    const span = el("span", "level-card");
    span.append(el("small", "level-hsk", "HSK"), el("b", "level-num", lv), el("small", "level-count", `${wordsOf(lv, "all").length}語`));
    wrap.className = "option level-option";
    wrap.append(input, span);
    $("levelList").appendChild(wrap);
  });
  $("homeBtn").addEventListener("click", () => {
    const inQuiz = !$("quiz").classList.contains("hidden") || !$("result").classList.contains("hidden");
    show(inQuiz ? "setup" : "menu");
  });
  $("toSetupBtn").addEventListener("click", () => show("setup"));
  $("quizInfoBtn").addEventListener("click", () => {
    const open = $("quizDetail").classList.toggle("hidden") === false;
    $("quizInfoBtn").setAttribute("aria-expanded", String(open));
    $("quizInfoBtn").classList.toggle("open", open);
  });
  $("speakBtn").addEventListener("click", () => speak(quiz.questions[quiz.index].zh));
  $("slowBtn").addEventListener("click", () => speak(quiz.questions[quiz.index].zh, 0.55));
  $("nextSetupBtn").addEventListener("click", () => show("setup"));
  // 問題タイプを変えたら、品詞・出題モードの表示を更新する
  document.querySelectorAll('input[name="kind"]').forEach((r) => r.addEventListener("change", renderSetup));
  $("nextBtn").addEventListener("click", nextQuestion);
  $("retryBtn").addEventListener("click", () => startQuiz(shuffle(quiz.questions), quiz.settings));
  $("retryMissedBtn").addEventListener("click", () => startQuiz(shuffle(quiz.missed), quiz.settings));
  $("listBtn").addEventListener("click", () => { listLevel = selected("level"); renderList(); show("list"); });
  // 復習する：最近まちがえた単語（最大10語）を、2画面目で選んでいる学習モード・出題モードで出題
  $("reviewBtn").addEventListener("click", () => {
    const words = recentMissed(10);
    if (words.length === 0) return;
    startQuiz(shuffle(words), { kind: "word", learn: selected("learn"), style: selected("style"), cat: "weak" });
  });
  $("goalBtn").addEventListener("click", () => {
    const open = $("goalPanel").classList.toggle("hidden") === false;
    $("goalBtn").setAttribute("aria-expanded", String(open));
  });
  $("calBtn").addEventListener("click", () => {
    const open = $("calPanel").classList.toggle("hidden") === false;
    $("calBtn").setAttribute("aria-expanded", String(open));
    if (open) { calMonth = new Date(); calMonth.setDate(1); calSelected = null; renderCalendar(); }
  });
  $("calPrev").addEventListener("click", () => { calMonth.setMonth(calMonth.getMonth() - 1); calSelected = null; renderCalendar(); });
  $("calNext").addEventListener("click", () => { calMonth.setMonth(calMonth.getMonth() + 1); calSelected = null; renderCalendar(); });
  $("resetBtn").addEventListener("click", () => {
    if (!confirm("すべての正解回数をリセットしますか？")) return;
    stats = {};
    saveStats();
    renderList();
  });
  // キーボード操作: 1〜4で選択、5でわからない、Enterで次へ
  document.addEventListener("keydown", (e) => {
    if ($("quiz").classList.contains("hidden")) return;
    if (!quiz.answered && /^[1-5]$/.test(e.key)) {
      // 1〜4: 選択肢、5: わからない（自己判定モードは 1: わかる、2: わからない）
      $("choices").querySelectorAll(".choice")[Number(e.key) - 1]?.click();
    } else if (quiz.answered && e.key === "Enter" && document.activeElement !== $("nextBtn")) {
      nextQuestion();
    }
  });

  pickVoice();
  try {
    const g = localStorage.getItem(GOAL_KEY);
    if (g && [...$("dailyGoal").options].some((o) => o.value === g)) $("dailyGoal").value = g;
  } catch (_) { /* 無視 */ }
  $("dailyGoal").addEventListener("change", () => {
    try { localStorage.setItem(GOAL_KEY, $("dailyGoal").value); } catch (_) { /* 無視 */ }
    if (daily.a > 0) saveHistory(); // 今日の目標も記録に反映
    renderDaily();
    if (!$("calPanel").classList.contains("hidden")) renderCalendar();
  });
  // 以前の版で記録した今日の分をカレンダーにも入れる
  if (daily.a > 0 && !history[daily.date]) saveHistory();
  renderDaily();
  // 音声の一覧は後から読み込まれることがあるので、そのたびに選び直す
  if ("speechSynthesis" in window) speechSynthesis.onvoiceschanged = pickVoice;

  show("menu");
})();
