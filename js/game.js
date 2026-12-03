// 画面に依存しないゲームロジック。ブラウザと Node のどちらでも動く。

export const NEAR_COUNT = 1000;

// お題 #1 の日付（日本時間）。以降は毎日 1 つずつ進む。
const EPOCH_DAY = Math.floor(Date.UTC(2026, 11, 3) / 86400000);
const JST_OFFSET_MS = 9 * 3600 * 1000;

export function puzzleNumber(now = new Date()) {
  const jstDay = Math.floor((now.getTime() + JST_OFFSET_MS) / 86400000);
  return jstDay - EPOCH_DAY + 1;
}

export function answerFor(answers, number) {
  const n = answers.length;
  return answers[(((number - 1) % n) + n) % n];
}

/** URL に入るお題の ID（今日より前のお題の番号、フリーのお題の番号）。 */
export function parseId(text) {
  return /^[1-9]\d{0,8}$/.test(text ?? "") ? Number(text) : null;
}

/** お題の番号の日付（日本時間）を「12/3」の形で返す。 */
export function puzzleDate(number) {
  const d = new Date((EPOCH_DAY + number - 1) * 86400000);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

/** 同じ ID なら、誰が・いつ開いても同じ答え。連番の ID でも答えが隣り合わないよう、ハッシュで散らす。 */
export function answerForSeed(answers, seed) {
  let h = (seed ^ 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return answers[h % answers.length];
}

const toHiragana = (s) => s.replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
const toKatakana = (s) => s.replace(/[\u3041-\u3096]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));

export class Dictionary {
  /**
   * @param meta words.json の内容
   * @param vectors 語数 × dim の int8 配列（行ごとに L2 正規化した値を 127 倍して丸めたもの）
   */
  constructor(meta, vectors) {
    this.version = meta.version;
    this.words = meta.words;
    this.dim = meta.dim;
    this.common = meta.common;
    this.answers = meta.answers;
    this.alias = new Map(Object.entries(meta.alias));
    this.index = new Map();
    this.words.forEach((w, i) => {
      if (!this.index.has(w)) this.index.set(w, i);
    });
    this.vec = vectors;
    this.invNorm = new Float32Array(this.words.length);
    for (let i = 0; i < this.words.length; i++) {
      let s = 0;
      const o = i * this.dim;
      for (let k = 0; k < this.dim; k++) s += vectors[o + k] * vectors[o + k];
      this.invNorm[i] = 1 / Math.sqrt(s || 1);
    }
  }

  /** 入力文字列から語を探す。表記ゆれ（ひらがな・カタカナ・旧表記）も吸収する。 */
  find(raw) {
    const s = raw.normalize("NFKC").replace(/\s+/g, "");
    if (!s) return null;
    for (const t of new Set([s, toHiragana(s), toKatakana(s)])) {
      if (this.index.has(t)) return this.index.get(t);
      if (this.alias.has(t)) return this.alias.get(t);
    }
    return null;
  }

  /** 全語に対する secret とのコサイン類似度 */
  similaritiesTo(secret) {
    const { dim, vec, invNorm } = this;
    const n = this.words.length;
    const out = new Float32Array(n);
    const so = secret * dim;
    for (let i = 0; i < n; i++) {
      const o = i * dim;
      let dot = 0;
      for (let k = 0; k < dim; k++) dot += vec[o + k] * vec[so + k];
      out[i] = dot * invNorm[i] * invNorm[secret];
    }
    return out;
  }

  /** secret を答えとしたときの順位づけ。頻出語（先頭 common 語）だけを母集団にする。 */
  ranking(secret) {
    const sims = this.similaritiesTo(secret);
    const ids = [];
    for (let i = 0; i < this.common; i++) if (i !== secret) ids.push(i);
    ids.sort((a, b) => sims[b] - sims[a]);
    const sorted = Float32Array.from(ids, (i) => sims[i]);
    return { secret, sims, sorted, top: ids.slice(0, NEAR_COUNT) };
  }
}

/** 1 が最も近い。答えそのものは 0。 */
export function rankOf(ranking, i) {
  if (i === ranking.secret) return 0;
  const s = ranking.sims[i];
  const { sorted } = ranking;
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] > s) lo = mid + 1;
    else hi = mid;
  }
  return lo + 1;
}

/** 近さの帯。画面の色分けと共有テキストで使う。 */
export function band(rank) {
  if (rank === 0) return "win";
  if (rank <= 10) return "hot";
  if (rank <= 100) return "warm";
  if (rank <= NEAR_COUNT) return "mild";
  return "cold";
}

/**
 * ヒントにする語を選ぶ。いま一番近い推測と答えの間にある語を返す。
 * 推測済みの語は避ける。出せる語が無ければ null。
 */
export function pickHint(ranking, guessedIds) {
  const guessed = new Set(guessedIds);
  let best = NEAR_COUNT + 1;
  for (const g of guessed) {
    const r = rankOf(ranking, g);
    if (r > 0 && r < best) best = r;
  }
  const start = Math.max(1, Math.floor(best / 2));
  for (let r = start; r < best; r++) {
    const id = ranking.top[r - 1];
    if (!guessed.has(id)) return id;
  }
  for (let r = start - 1; r >= 1; r--) {
    const id = ranking.top[r - 1];
    if (!guessed.has(id)) return id;
  }
  return null;
}
