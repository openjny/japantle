import {
  Dictionary,
  NEAR_COUNT,
  answerFor,
  answerForSeed,
  band,
  parseId,
  pickHint,
  puzzleDate,
  puzzleNumber,
  rankOf,
} from "./game.js";

const $ = (id) => document.getElementById(id);
const STORE_PREFIX = "japantle:";
const FREE_HISTORY_MAX = 50; // 保存しておくフリーのお題の数。超えたら古いものから消す
const ARCHIVE_DAYS = 30; // 「過去のお題」に並べる日数

const store = {
  get(key, fallback) {
    try {
      const raw = localStorage.getItem(STORE_PREFIX + key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(STORE_PREFIX + key, JSON.stringify(value));
    } catch {
      // 保存できない環境（プライベートモードなど）でも遊べるようにする
    }
  },
  remove(key) {
    try {
      localStorage.removeItem(STORE_PREFIX + key);
    } catch {
      // 同上
    }
  },
};

const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = (sim) => (sim * 100).toFixed(2);

const TEPID_RATIO = 0.6; // 1000 位の類似度の何割以上なら「ぬるい」とするか
const SEARCH_URL = "https://www.google.com/search?q=";

let dict;
let game; // { mode, number, seed, record, ranking }。number は日ごとのお題の番号、seed はフリーのお題の ID
let latestId = null; // 一覧の先頭に色つきで出す推測
let popId = null; // いま追加した推測。1000 位以内なら、その行の演出を 1 回だけ再生する
let sortMode = store.get("sort", "similarity");

// ---------- 読み込み ----------

async function loadDictionary() {
  const progress = $("load-progress");
  const meta = await (await fetch("data/words.json")).json();
  progress.value = 10;
  const res = await fetch("data/vectors.bin");
  if (!res.ok) throw new Error(`vectors.bin: ${res.status}`);
  const total = meta.words.length * meta.dim;
  const buf = new Uint8Array(total);
  const reader = res.body.getReader();
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf.set(value.subarray(0, Math.min(value.length, total - got)), got);
    got += value.length;
    progress.value = 10 + (90 * Math.min(got, total)) / total;
  }
  if (got !== total) throw new Error("vectors.bin のサイズが一致しません");
  return new Dictionary(meta, new Int8Array(buf.buffer));
}

// ---------- ゲーム状態 ----------

function newRecord(answer) {
  return { v: dict.version, answer, guesses: [], status: "playing", counted: false };
}

/** id は、日ごとのお題なら番号（省略すると今日）、フリーならお題の ID。 */
function startGame(mode, id = null) {
  const number = mode === "daily" ? (id ?? puzzleNumber()) : null;
  const seed = mode === "free" ? id : null;
  const key = mode === "daily" ? `daily:${number}` : `free:${seed}`;
  let record = store.get(key, null);
  if (!record || record.v !== dict.version) {
    record = newRecord(mode === "daily" ? answerFor(dict.answers, number) : answerForSeed(dict.answers, seed));
  }
  game = { mode, number, seed, record, ranking: dict.ranking(record.answer) };
  latestId = null;
  popId = null;
  setMessage("");
  render();
  $("guess-input").value = "";
  $("guess-input").focus();
}

const isToday = () => game.mode === "daily" && game.number === puzzleNumber();

// ---------- お題の URL ----------
// 今日のお題は URL のまま。過去の日は ?game=<番号>、フリーは ?free=<ID> でお題を指す。
// 番号や ID から答えが決まるので、リンクを渡せば同じお題を遊べる。

function routeQuery(mode, id) {
  if (mode === "free") return `?free=${id}`;
  return id !== null && id !== puzzleNumber() ? `?game=${id}` : "";
}

function currentRoute() {
  const params = new URLSearchParams(location.search);
  const free = parseId(params.get("free"));
  if (free) return { mode: "free", id: free };
  const past = parseId(params.get("game"));
  return { mode: "daily", id: past && past < puzzleNumber() ? past : null }; // 今日より先のお題は開けない
}

function navigate(mode, id = null) {
  const url = location.pathname + routeQuery(mode, id);
  if (url !== location.pathname + location.search) history.pushState(null, "", url);
  startGame(mode, id);
}

function newSeed() {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return 100000 + (buf[0] % 900000);
}

function newFreeGame() {
  navigate("free", newSeed());
}

/** 共有用の絶対 URL。今日のお題以外は、そのお題を指す。 */
function puzzleUrl() {
  const url = new URL(location.href);
  url.search = routeQuery(game.mode, game.mode === "free" ? game.seed : game.number);
  url.hash = "";
  return url.href;
}

// ---------- 保存 ----------

function save() {
  const { mode, number, seed, record } = game;
  if (mode === "daily") {
    store.set(`daily:${number}`, record);
    return;
  }
  store.set(`free:${seed}`, record);
  const index = store.get("free-index", []).filter((s) => s !== seed);
  index.unshift(seed);
  for (const old of index.splice(FREE_HISTORY_MAX)) store.remove(`free:${old}`);
  store.set("free-index", index);
}

function guessInfo(guess, order) {
  const { ranking } = game;
  return { ...guess, order, sim: ranking.sims[guess.id], rank: rankOf(ranking, guess.id) };
}

/** 受け付けたら true。辞書にない語は false を返し、入力欄はそのまま残す。 */
function submitGuess(raw) {
  const { record } = game;
  const text = raw.trim();
  if (record.status !== "playing" || !text) return false;
  const id = dict.find(text);
  if (id === null) {
    setMessage(`「${text}」は辞書にありません。名詞・動詞・形容詞を、動詞と形容詞は基本形で入力してください。`);
    return false;
  }
  if (record.guesses.some((g) => g.id === id)) {
    latestId = id;
    setMessage(`「${dict.words[id]}」はすでに推測済みです。`, "info");
    render();
    return true;
  }
  addGuess(id, false);
  const shown = dict.words[id];
  setMessage(shown !== text.normalize("NFKC") ? `「${text}」を「${shown}」として判定しました。` : "", "info");
  return true;
}

function addGuess(id, hint) {
  const { record, ranking } = game;
  record.guesses.push({ id, hint });
  latestId = id;
  popId = id;
  if (id === ranking.secret) finish("won");
  save();
  render();
}

function finish(status) {
  const { record } = game;
  record.status = status;
  if (isToday() && !record.counted) { // 過去のお題やフリーは成績に入れない
    record.counted = true;
    updateStats(status === "won", record.guesses.length);
  }
  save();
}

function giveHint() {
  const { record, ranking } = game;
  if (record.status !== "playing") return;
  const id = pickHint(ranking, record.guesses.map((g) => g.id));
  if (id === null) {
    setMessage("これ以上近い語のヒントは出せません。あと一歩です。", "info");
    return;
  }
  addGuess(id, true);
  setMessage(`ヒント：「${dict.words[id]}」は答えに近い語です。`, "info");
}

function giveUp() {
  if (game.record.status !== "playing") return;
  if (!confirm("ギブアップして答えを見ますか？")) return;
  finish("gaveup");
  render();
  showNearDialog("答え", game.record.answer, game.ranking);
}

// ---------- 成績 ----------

function updateStats(won, guessCount) {
  const s = store.get("stats", { played: 0, won: 0, streak: 0, best: 0, lastWon: 0, total: 0 });
  s.played += 1;
  if (won) {
    s.won += 1;
    s.total += guessCount;
    s.streak = s.lastWon === game.number - 1 ? s.streak + 1 : 1;
    s.best = Math.max(s.best, s.streak);
    s.lastWon = game.number;
  } else {
    s.streak = 0;
  }
  store.set("stats", s);
}

function renderStats() {
  const s = store.get("stats", { played: 0, won: 0, streak: 0, best: 0, total: 0 });
  const avg = s.won ? (s.total / s.won).toFixed(1) : "–";
  $("stats-body").innerHTML = `
    <div class="stat-grid">
      <div><b>${s.played}</b><span>挑戦</span></div>
      <div><b>${s.won}</b><span>正解</span></div>
      <div><b>${s.streak}</b><span>連続正解</span></div>
      <div><b>${avg}</b><span>平均推測数</span></div>
    </div>
    <p class="far">最長連続正解：${s.best} 日。成績はこのブラウザにだけ保存されます。</p>`;
}

// ---------- 描画 ----------

function setMessage(text, kind = "error") {
  const el = $("message");
  el.textContent = text;
  el.className = kind === "info" ? "message info" : "message";
}

/** 「近さ」の列。上位 1000 語なら帯グラフ（答え自身が 1000、いちばん近い語が 999）、圏外は冷たさだけ。 */
function proximityHTML(g) {
  if (g.rank === 0) return `<span class="bar" style="--fill:100%">正解！</span>`;
  if (g.rank < NEAR_COUNT) {
    const value = NEAR_COUNT - g.rank;
    return `<span class="bar" style="--fill:${((value / NEAR_COUNT) * 100).toFixed(1)}%">${value} / ${NEAR_COUNT}</span>`;
  }
  const tepid = g.sim >= TEPID_RATIO * game.ranking.sorted[NEAR_COUNT - 1];
  return tepid ? "(ぬるい)" : "(冷たい)";
}

/** 1000 位以内の語を出したときの演出の段階。圏外なら null。CSS の .pop-<段階> に対応する。 */
function popTier(rank) {
  if (rank === 0) return "win";
  if (rank <= 10) return "hot";
  if (rank <= 100) return "warm";
  return rank < NEAR_COUNT ? "mild" : null;
}

function rowHTML(g, extraClass = "") {
  const word = dict.words[g.id];
  const tag = g.hint ? `<span class="hint-tag">ヒント</span>` : "";
  return `<div class="row ${extraClass}">
    <span class="c-n">${g.order}</span>
    <span class="c-w"><a href="${SEARCH_URL}${encodeURIComponent(word)}" target="_blank" rel="noopener noreferrer">${esc(word)}</a>${tag}</span>
    <span class="c-s">${g.rank === 0 ? "100.00" : fmt(g.sim)}</span>
    <span class="c-p">${proximityHTML(g)}</span>
  </div>`;
}

function render() {
  const { record, mode, number, seed, ranking } = game;
  const playing = record.status === "playing";
  const today = isToday();
  const label = {
    daily: today ? `ゲーム #${number}` : `ゲーム #${number}（${puzzleDate(number)} のお題・成績には入りません）`,
    free: `フリー #${seed}（成績には入りません）`,
  };
  $("puzzle-label").textContent = label[mode];
  for (const b of document.querySelectorAll("[data-mode]")) b.classList.toggle("is-active", (b.dataset.mode === "daily" ? today : mode === "free"));
  for (const b of document.querySelectorAll("#menu [data-action]")) {
    b.classList.toggle("is-active", (b.dataset.action === "today" && today) || (b.dataset.action === "free" && mode === "free"));
  }

  $("btn-guess").disabled = !playing;
  $("guess-input").disabled = !playing;
  $("btn-hint").disabled = !playing;
  $("btn-giveup").disabled = !playing;
  $("btn-new").hidden = mode !== "free";
  $("btn-link").hidden = today && mode === "daily";

  $("range-info").innerHTML =
    `答えに最も近い語の類似度は <strong>${fmt(ranking.sorted[0])}</strong>、10位は <strong>${fmt(ranking.sorted[9])}</strong>、` +
    `${NEAR_COUNT}位は <strong>${fmt(ranking.sorted[NEAR_COUNT - 1])}</strong> です。`;

  const infos = record.guesses.map((g, i) => guessInfo(g, i + 1));
  $("history").hidden = infos.length === 0;
  const latest = infos.find((g) => g.id === latestId) ?? infos[infos.length - 1];
  const tier = latest && latest.id === popId ? popTier(latest.rank) : null;
  $("latest-row").innerHTML = latest ? rowHTML(latest, tier ? `latest pop pop-${tier}` : "latest") : "";
  popId = null; // 並べ替えなどの再描画では、演出を繰り返さない

  const rest = infos.filter((g) => g !== latest);
  if (sortMode === "similarity") rest.sort((a, b) => b.sim - a.sim);
  $("guess-body").innerHTML = rest.map((g) => rowHTML(g)).join("");
  $("sort-label").textContent = sortMode === "similarity" ? "- 類似度順" : "- 推測順";
  document.querySelector(".sortline").hidden = rest.length === 0;
  document.querySelector(".sep").hidden = rest.length === 0;

  renderResult();
}

function renderResult() {
  const { record, mode } = game;
  const el = $("result");
  el.hidden = record.status === "playing";
  if (record.status === "playing") return;
  const won = record.status === "won";
  const hints = record.guesses.filter((g) => g.hint).length;
  el.innerHTML = `
    <h2>${won ? "正解です！" : "答えは…"}</h2>
    <div class="answer">${esc(dict.words[record.answer])}</div>
    <p>${won ? `${record.guesses.length}回目で正解（ヒント ${hints}回）` : `${record.guesses.length}回の推測でギブアップ`}</p>
    <div class="row-actions">
      ${won ? `<button type="button" id="btn-share">結果をコピー</button>` : ""}
      <button type="button" id="btn-near">答えに近い語を見る</button>
      ${mode === "free" ? `<button type="button" id="btn-next">次のお題へ</button>` : ""}
    </div>`;
  $("btn-near")?.addEventListener("click", () => showNearDialog("答えに近い語", record.answer, game.ranking));
  $("btn-share")?.addEventListener("click", shareResult);
  $("btn-next")?.addEventListener("click", newFreeGame);
}

function nearListHTML(ranking, count = 30) {
  const items = ranking.top.slice(0, count).map(
    (id, i) => `<li><span>${i + 1}. ${esc(dict.words[id])}</span><span class="s">${fmt(ranking.sims[id])}</span></li>`,
  );
  return `<ul class="near-list">${items.join("")}</ul>`;
}

function showNearDialog(title, answerId, ranking) {
  $("reveal-title").textContent = title;
  $("reveal-body").innerHTML =
    `<p class="dlg-answer">${esc(dict.words[answerId])}</p>` +
    `<p class="far">答えに近い順（類似度）</p>${nearListHTML(ranking)}`;
  $("dlg-reveal").showModal();
}

const STATES = { won: "正解", gaveup: "ギブアップ", playing: "挑戦中" };

function showArchive() {
  const today = puzzleNumber();
  const items = [];
  for (let n = today - 1; n >= Math.max(1, today - ARCHIVE_DAYS); n--) {
    const r = store.get(`daily:${n}`, null);
    const saved = r && r.v === dict.version ? r : null;
    const state = saved ? `${STATES[saved.status]}・${saved.guesses.length}回` : "未挑戦";
    const answer = saved && saved.status !== "playing" ? esc(dict.words[saved.answer]) : "";
    items.push(
      `<li><a href="?game=${n}" data-game="${n}">#${n}</a><span>${puzzleDate(n)}・${state}</span><span class="far">${answer}</span></li>`,
    );
  }
  $("archive-body").innerHTML = items.length
    ? `<ul class="link-list">${items.join("")}</ul>`
    : "<p>まだ過去のお題はありません。明日から遊べます。</p>";
  $("dlg-archive").showModal();
}

function showFreeHistory() {
  const items = [];
  for (const seed of store.get("free-index", [])) {
    const r = store.get(`free:${seed}`, null);
    if (!r || r.v !== dict.version) continue;
    const answer = r.status === "playing" ? "" : esc(dict.words[r.answer]);
    items.push(
      `<li><a href="?free=${seed}" data-free="${seed}">#${seed}</a><span>${STATES[r.status]}・${r.guesses.length}回</span><span class="far">${answer}</span></li>`,
    );
  }
  $("history-body").innerHTML = items.length
    ? `<ul class="link-list">${items.join("")}</ul>`
    : "<p>まだ記録がありません。フリーで推測すると、ここに残ります。</p>";
  $("dlg-history").showModal();
}

function shareText() {
  const { record, ranking, mode, number, seed } = game;
  const counts = { hot: 0, warm: 0, mild: 0, cold: 0 };
  for (const g of record.guesses) {
    const b = band(rankOf(ranking, g.id));
    if (b in counts) counts[b] += 1;
  }
  const hints = record.guesses.filter((g) => g.hint).length;
  const head = mode === "daily" ? `Japantle #${number}（${puzzleDate(number)}）` : `Japantle フリー #${seed}`;
  return [
    head,
    `${record.guesses.length}回で正解 🎉（ヒント ${hints}回）`,
    `🟥 ${counts.hot}  🟧 ${counts.warm}  🟨 ${counts.mild}  ⬜ ${counts.cold}`,
    puzzleUrl(),
  ].join("\n");
}

async function copyText(text, doneMessage) {
  try {
    await navigator.clipboard.writeText(text);
    setMessage(doneMessage, "info");
  } catch {
    prompt("コピーして共有してください", text);
  }
}

const shareResult = () => copyText(shareText(), "結果をクリップボードにコピーしました。");
const copyPuzzleLink = () => copyText(puzzleUrl(), "このお題のリンクをコピーしました。開いた人は同じお題で遊べます。");

// ---------- 初期化 ----------

function setupTheme() {
  const saved = store.get("theme", null);
  if (saved) document.documentElement.dataset.theme = saved;
}

function toggleTheme() {
  const current =
    document.documentElement.dataset.theme || (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
  const next = current === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  store.set("theme", next);
}

function setMenu(open) {
  $("menu").hidden = !open;
  $("btn-menu").setAttribute("aria-expanded", String(open));
}

function openHelp() {
  const faq = $("faq");
  faq.querySelector("details").open = true;
  faq.scrollIntoView({ behavior: "smooth", block: "start" });
}

const ACTIONS = {
  today: () => navigate("daily"),
  free: newFreeGame,
  archive: showArchive,
  history: showFreeHistory,
  help: openHelp,
  stats: () => {
    renderStats();
    $("dlg-stats").showModal();
  },
  theme: toggleTheme,
};

function setupEvents() {
  const input = $("guess-input");
  const submit = () => {
    if (submitGuess(input.value)) input.value = "";
    else input.select();
    input.focus();
  };
  // 変換確定の Enter では送信しない（日本語 IME 対策）
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      submit();
    }
  });
  $("guess-form").addEventListener("submit", (e) => {
    e.preventDefault();
    submit();
  });
  $("btn-hint").addEventListener("click", giveHint);
  $("btn-giveup").addEventListener("click", giveUp);
  $("btn-new").addEventListener("click", newFreeGame);
  $("btn-link").addEventListener("click", copyPuzzleLink);
  $("btn-sort").addEventListener("click", () => {
    sortMode = sortMode === "similarity" ? "order" : "similarity";
    store.set("sort", sortMode);
    render();
  });

  $("btn-menu").addEventListener("click", () => setMenu($("menu").hidden));
  document.addEventListener("click", (e) => {
    const link = e.target.closest("[data-free], [data-game]");
    if (link) {
      e.preventDefault();
      link.closest("dialog")?.close();
      if (link.dataset.free) navigate("free", Number(link.dataset.free));
      else navigate("daily", Number(link.dataset.game));
      return;
    }
    const target = e.target.closest("[data-action]");
    if (target) {
      setMenu(false);
      ACTIONS[target.dataset.action]();
    } else if (!e.target.closest(".menu-wrap")) {
      setMenu(false);
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") setMenu(false);
  });
  window.addEventListener("popstate", () => {
    const route = currentRoute();
    startGame(route.mode, route.id);
  });
}

async function main() {
  setupTheme();
  try {
    dict = await loadDictionary();
  } catch (err) {
    console.error(err);
    $("loading").innerHTML =
      "<p>辞書を読み込めませんでした。HTTP サーバー経由で開いてください（例：<code>uv run python -m http.server</code>）。</p>";
    return;
  }
  setupEvents();
  $("loading").hidden = true;
  $("game").hidden = false;
  const route = currentRoute();
  const canonical = location.pathname + routeQuery(route.mode, route.id);
  if (canonical !== location.pathname + location.search) history.replaceState(null, "", canonical); // 不正な番号は消す
  startGame(route.mode, route.id);
}

main();
