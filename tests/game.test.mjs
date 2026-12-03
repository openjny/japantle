import { test } from "node:test";
import assert from "node:assert/strict";
import { Dictionary, answerFor, answerForSeed, band, parseId, pickHint, puzzleDate, puzzleNumber, rankOf } from "../js/game.js";

// 2 次元に並べた小さな辞書。答え「猫」に近い順：犬 > 鳥 > 車 > 山
const angles = { 猫: 0, 犬: 10, 鳥: 30, 車: 60, 山: 100, 海: 170 };
const words = Object.keys(angles);
const vectors = new Int8Array(
  words.flatMap((w) => {
    const r = (angles[w] * Math.PI) / 180;
    return [Math.round(127 * Math.cos(r)), Math.round(127 * Math.sin(r))];
  }),
);
const meta = {
  version: "t",
  dim: 2,
  common: words.length,
  words,
  answers: [0],
  alias: { ねこ: 0, ヤマ: 4 },
};
const dict = new Dictionary(meta, vectors);

test("お題は日本時間 0 時に切り替わる", () => {
  assert.equal(puzzleNumber(new Date("2026-12-02T14:59:59Z")), 0);
  assert.equal(puzzleNumber(new Date("2026-12-02T15:00:00Z")), 1);
  assert.equal(puzzleNumber(new Date("2026-12-03T15:00:00Z")), 2);
});

test("お題リストは一周したら先頭に戻る", () => {
  assert.equal(answerFor([10, 11, 12], 1), 10);
  assert.equal(answerFor([10, 11, 12], 4), 10);
  assert.equal(answerFor([10, 11, 12], 0), 12);
});

test("フリーの ID は、同じなら同じ答えになり、連番でも答えが散らばる", () => {
  const answers = Array.from({ length: 50 }, (_, i) => i);
  assert.equal(answerForSeed(answers, 482913), answerForSeed(answers, 482913));
  const picked = new Set();
  for (let seed = 100000; seed < 100200; seed++) picked.add(answerForSeed(answers, seed));
  assert.ok(picked.size > 40, `200 個の連番 ID で ${picked.size} 種類しか出ない`);
});

test("URL の ID は 1〜9 桁の正の整数だけ受け付ける", () => {
  assert.equal(parseId("482913"), 482913);
  for (const bad of ["0", "012", "-5", "1e3", "12.5", "abc", "1234567890", "", null]) {
    assert.equal(parseId(bad), null, String(bad));
  }
});

test("お題の番号から日本時間の日付が出る", () => {
  assert.equal(puzzleDate(1), "12/3");
  assert.equal(puzzleDate(2), "12/4");
  assert.equal(puzzleDate(30), "1/1"); // 年またぎ
});

test("表記ゆれ（全角・ひらがな・カタカナ・別名）を吸収して探せる", () => {
  assert.equal(dict.find(" 猫 "), 0);
  assert.equal(dict.find("ねこ"), 0);
  assert.equal(dict.find("ネコ"), 0); // カタカナ → ひらがなの別名
  assert.equal(dict.find("やま"), 4); // ひらがな → カタカナの別名
  assert.equal(dict.find("え"), null);
  assert.equal(dict.find("  "), null);
});

test("順位は答えに近い語ほど小さい", () => {
  const r = dict.ranking(0);
  assert.equal(rankOf(r, 0), 0);
  assert.deepEqual(
    ["犬", "鳥", "車", "山", "海"].map((w) => rankOf(r, dict.find(w))),
    [1, 2, 3, 4, 5],
  );
  assert.deepEqual(r.top, [1, 2, 3, 4, 5]);
  assert.equal(band(rankOf(r, 1)), "hot");
  assert.equal(band(1001), "cold");
});

test("ヒントは推測済みの語を避け、いま一番近い推測より答えに近い語を返す", () => {
  const r = dict.ranking(0);
  const hint = pickHint(r, [dict.find("山")]); // 4 位
  assert.ok([1, 2, 3].includes(rankOf(r, hint)));
  assert.equal(pickHint(r, [dict.find("犬")]), null); // 1 位より近い語は無い
  assert.notEqual(pickHint(r, [dict.find("山"), dict.find("鳥")]), dict.find("鳥"));
});
