# /// script
# requires-python = ">=3.12"
# dependencies = ["gensim", "numpy", "sudachipy", "sudachidict_core"]
# ///
"""chiVe (単語ベクトル) と SudachiDict (品詞・表記) から、ブラウザ用の語彙とベクトルを作る。

    uv run build/build.py

初回は chiVe v1.3 mc90 (約 460MB) と SudachiDict の辞書 CSV を build/.cache に取得する。
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import random
import re
import tarfile
import urllib.request
import zipfile
from collections import defaultdict
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / "build" / ".cache"
OUT = ROOT / "data"

CHIVE_URL = "https://sudachi.s3-ap-northeast-1.amazonaws.com/chive/chive-1.3-mc90_gensim.tar.gz"
SUDACHI_BASE = "https://d2ej7fkh96fzlu.cloudfront.net/sudachidict-raw/20240109/"
SUDACHI_FILES = ["small_lex.zip", "core_lex.zip"]

# 辞書に載っている語のうち、ゲームで推測してよい品詞。
POS_OK = {
    ("名詞", "普通名詞"): "n",
    ("名詞", "固有名詞"): "p",
    ("動詞", "一般"): "v",
    ("形容詞", "一般"): "a",
    ("形状詞", "一般"): "a",
}
# 「年」「円」のような助数詞、指示語、形式名詞などは推測語にしない。
NOUN_SUB_OK = {"一般", "サ変可能", "形状詞可能", "サ変形状詞可能", "副詞可能", "助数詞可能"}
BLOCK_POS = {"助詞", "助動詞", "感動詞", "代名詞", "接続詞", "連体詞"}
STOPWORDS = set(
    "こと もの ため ところ ほう よう わけ はず つもり うち せい とき ほか ころ くらい ぐらい "
    "だけ ばかり まま みたい やつ さん たち こちら そちら あちら どちら これ それ あれ どれ "
    "ここ そこ あそこ どこ だれ なに なん いま いつ いろいろ あなた わたし みんな ひとつ ふたつ "
    "御 的 性 化 用 中 上 下 内 外 者 等 様 氏 型 式 法 手 気 所 他 分 場 点 面 方 事 物 為 訳 筈 "
    "此の 其の 彼の 如何 何故 "
    "ココ ウチ サン マス アナ マチ モン ルイ トム ラム レイ マイ シン ハリ ゴー ノー イン オン アン オブ ブラ ラン セブ バリ セル ヒル".split()
)
# 1 文字の語は紛らわしい断片が多いので、実在の名詞として通用するものだけ許す。
SINGLE_CHAR_EXTRA = "人心身命愛夢力音色味柄糸紙絵歌詩酒茶肉卵塩砂糖油米麦豆芋瓜貝虫鳥魚犬猫牛馬羊豚蛇亀蛙熊鹿猿鼠虎竜龍鬼神仏王姫妃母父兄弟姉妹夫妻嫁孫"
SHORT_KATAKANA_RANK_CAP = 12000  # 2 文字のカタカナは略語・人名の断片が多い
ANSWER_MIN_N10 = 42  # 出題語の 10 位の類似度の下限
COMMON_RANK = 40000  # 近さの順位づけに使う語彙の頻度上限
CATEGORY_RANK_CAP = {"n": 100000, "p": 40000, "v": 60000, "a": 60000}
# 見出しが Sudachi の正規化でかなぐり捨てた形になってしまうものの手当て。
DISPLAY_OVERRIDE = {
    "御勧め": "おすすめ", "御願い": "お願い", "御洒落": "おしゃれ", "御腹": "お腹", "御八つ": "おやつ",
    "御店": "お店", "御客様": "お客様", "御陰": "おかげ", "御参り": "お参り", "御節介": "おせっかい",
    "御御籤": "おみくじ", "御御御付け": "おみおつけ", "御飯": "ご飯", "御覧": "ご覧", "纏め": "まとめ",
    "切っ掛け": "きっかけ", "殆ど": "ほとんど", "今迄": "今まで", "因み": "ちなみ", "如何": "いかが",
    "幾ら": "いくら", "幾つ": "いくつ", "侭": "まま", "筈": "はず", "勿体": "もったい",
    "有り": "あり", "沢山": "たくさん", "出来る": "できる", "矢張り": "やはり", "屹度": "きっと",
}

SMALL_KANA = re.compile(r"[ゃゅょぁぃぅぇぉゎっー]")
HIRA = re.compile(r"^[\u3041-\u3096ー]+$")
KATA = re.compile(r"^[\u30A1-\u30FAー]+$")
OKCHARS = re.compile(r"^[\u3041-\u3096\u30A1-\u30FA\u30FC\u4E00-\u9FFF々〆]+$")


def fetch(url: str, dest: Path) -> Path:
    if dest.exists():
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    print(f"download {url}")
    with urllib.request.urlopen(url) as r, open(dest, "wb") as f:
        while chunk := r.read(1 << 20):
            f.write(chunk)
    return dest


def load_chive():
    from gensim.models import KeyedVectors

    kv_path = CACHE / "chive-1.3-mc90_gensim" / "chive-1.3-mc90.kv"
    if not kv_path.exists():
        tgz = fetch(CHIVE_URL, CACHE / "chive-1.3-mc90_gensim.tar.gz")
        with tarfile.open(tgz) as t:
            t.extractall(CACHE)
    return KeyedVectors.load(str(kv_path))


def load_sudachi():
    """normalized -> [(cost, pos1, pos2, pos3, conj)], surface -> {normalized}"""
    by_norm = defaultdict(list)
    by_surface = defaultdict(set)
    for name in SUDACHI_FILES:
        z = zipfile.ZipFile(fetch(SUDACHI_BASE + name, CACHE / name))
        member = next(n for n in z.namelist() if n.endswith(".csv"))
        with z.open(member) as f:
            for r in csv.reader(io.TextIOWrapper(f, encoding="utf-8")):
                if len(r) < 13 or r[1] == "-1":  # -1 は形態素解析に使われない見出し
                    continue
                by_norm[r[12]].append((int(r[3]), r[5], r[6], r[7], r[9]))
                if r[5] == "名詞" or r[10].startswith(("終止形", "連体形")):  # 活用形は原形だけ受け付ける
                    by_surface[r[0]].add((r[12], r[5], r[6]))
    return by_norm, by_surface


def classify(word: str, rank: int, by_norm, answers: set[str]) -> str | None:
    if not OKCHARS.match(word) or word.startswith("ー") or word in STOPWORDS:
        return None
    rows = by_norm.get(word)
    if not rows:
        return None
    ok, block = [], None
    for cost, p1, p2, p3, _ in rows:
        if p1 in BLOCK_POS:
            block = cost if block is None else min(block, cost)
        cat = POS_OK.get((p1, p2))
        if cat is None or (cat == "n" and p3 not in NOUN_SUB_OK) or (cat == "p" and p3 != "地名"):
            continue
        ok.append((cost, cat))
    if not ok:
        return None
    cost, cat = min(ok)
    if block is not None and block < cost:  # 主な用法が助詞・感動詞などの語は除く
        return None
    if rank > CATEGORY_RANK_CAP[cat]:
        return None
    n = len(word)
    if n == 1:
        return cat if (word in answers or word in SINGLE_CHAR_EXTRA) else None
    if HIRA.match(word):
        # 「ちゃん」「しょう」のような 1 拍の断片や、ひらがなだけの固有名詞は除く。
        if cat == "p" or len(SMALL_KANA.sub("", word)) < 3:
            return None
    elif KATA.match(word):
        if n < 2 or (n == 2 and rank > SHORT_KATAKANA_RANK_CAP):
            return None
    return cat


def answer_key(word: str, tokenizer, kv) -> str | None:
    """出題語を chiVe の見出し（Sudachi 正規化形）に直す。複数語に割れる複合語は None。"""
    from sudachipy import tokenizer as T

    ms = tokenizer.tokenize(word, T.Tokenizer.SplitMode.C)
    if len(ms) != 1:
        return None
    key = ms[0].normalized_form()
    return key if key in kv.key_to_index else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dim", type=int, default=128)
    ap.add_argument("--drop-pcs", type=int, default=2, help="平均と上位主成分を除く数")
    ap.add_argument("--seed", type=int, default=20261203)
    args = ap.parse_args()

    kv = load_chive()
    by_norm, by_surface = load_sudachi()

    from sudachipy import dictionary

    tokenizer = dictionary.Dictionary().create()
    answer_words: list[str] = []
    forced_key: dict[str, str] = {}  # 「表示=見出し」の指定
    for line in (ROOT / "build" / "answers.txt").read_text(encoding="utf-8").splitlines():
        for token in line.split("#")[0].split():
            shown, _, key = token.partition("=")
            answer_words.append(shown)
            if key:
                forced_key[shown] = key
    answer_words = list(dict.fromkeys(answer_words))
    answer_set = set(answer_words)
    answer_key_of = {w: forced_key.get(w) or answer_key(w, tokenizer, kv) for w in answer_words}

    chosen: dict[str, str] = {}
    for rank, w in enumerate(kv.index_to_key):
        c = classify(w, rank, by_norm, answer_set)
        if c:
            chosen[w] = c
    for key in answer_key_of.values():  # 出題語は頻度や品詞に関わらず語彙に含める
        if key:
            chosen.setdefault(key, "n")
    # 頻出語を前に並べ、先頭 common 語を「近さの順位」の母集団にする。
    vocab = sorted(chosen, key=lambda w: (kv.key_to_index[w] > COMMON_RANK, kv.key_to_index[w]))
    common = sum(kv.key_to_index[w] <= COMMON_RANK for w in vocab)
    cats = [chosen[w] for w in vocab]
    index = {w: i for i, w in enumerate(vocab)}
    print("vocab", len(vocab), "common", common, {c: cats.count(c) for c in "npva"})

    # 表記ゆれ。ひらがな・カタカナ・旧表記から正規化語へ。頻度の高い語を優先。
    alias: dict[str, int] = {}
    for surface, targets in by_surface.items():
        if surface in index or not OKCHARS.match(surface) or (len(surface) < 2 and not KANJI_OK(surface)):
            continue
        cands = [index[n] for n, p1, p2 in targets if n in index and n != surface and p1 in ("名詞", "動詞", "形容詞", "形状詞")]
        if cands:
            alias[surface] = min(cands)
    print("alias", len(alias))

    # 出題語。画面には出題リストに書いた表記を使う。
    answers: list[int] = []
    display = list(vocab)
    unresolved = []
    for w in answer_words:
        key = answer_key_of[w]
        if key is None:
            unresolved.append(w)
            continue
        i = index[key]
        if i in answers:
            continue
        answers.append(i)
        if w == vocab[i] or w not in index:
            display[i] = w
    for i, w in enumerate(vocab):
        if display[i] == w and w in DISPLAY_OVERRIDE:
            display[i] = DISPLAY_OVERRIDE[w]
    print("unresolved answers", unresolved)

    # 表示名と正規化形が異なる語は、正規化形でも引けるようにする。
    for i, w in enumerate(vocab):
        if display[i] != w:
            alias.setdefault(w, i)

    # ベクトル: 平均と上位主成分を除き、PCA で次元を落とし、int8 に量子化。
    X = np.stack([kv[w] for w in vocab]).astype(np.float32)
    X /= np.linalg.norm(X, axis=1, keepdims=True)
    X -= X.mean(axis=0)
    _, _, vt = np.linalg.svd(X[np.random.default_rng(0).choice(len(X), 30000, replace=False)], full_matrices=False)
    X = X - (X @ vt[: args.drop_pcs].T) @ vt[: args.drop_pcs]
    cov = (X.T @ X) / len(X)
    w_, v_ = np.linalg.eigh(cov)
    P = v_[:, ::-1][:, : args.dim]
    Y = X @ P
    Y /= np.linalg.norm(Y, axis=1, keepdims=True)
    q = np.clip(np.round(Y * 127), -127, 127).astype(np.int8)

    report_fidelity(X[:common], q[:common], [a for a in answers if a < common])

    # 近い語がはっきりしない多義語（風・目・針など）は出題しない。
    Qf = q.astype(np.float32)
    Qf /= np.linalg.norm(Qf, axis=1, keepdims=True)
    kept, dropped = [], []
    for a in answers:
        sims = np.sort(Qf[:common] @ Qf[a])[::-1]
        n10 = sims[10 if a < common else 9] * 100
        (kept if n10 >= ANSWER_MIN_N10 else dropped).append(a)
    print("answers", len(kept), "dropped (近い語が曖昧)", [display[a] for a in dropped])
    answers = kept
    random.Random(args.seed).shuffle(answers)

    OUT.mkdir(exist_ok=True)
    (OUT / "vectors.bin").write_bytes(q.tobytes())
    version = hashlib.sha1(json.dumps([display, answers, args.dim]).encode()).hexdigest()[:8]
    meta = {
        "version": version,
        "dim": args.dim,
        "common": common,
        "words": display,
        "alias": alias,
        "answers": answers,
    }
    (OUT / "words.json").write_text(json.dumps(meta, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print("wrote", OUT, (OUT / "vectors.bin").stat().st_size, (OUT / "words.json").stat().st_size)


def KANJI_OK(s: str) -> bool:
    return bool(re.match(r"^[\u4E00-\u9FFF]$", s))


def report_fidelity(X: np.ndarray, q: np.ndarray, answers: list[int]):
    """量子化・次元圧縮前後で、上位 1000 語の顔ぶれがどれだけ保たれるか。"""
    Xn = X / np.linalg.norm(X, axis=1, keepdims=True)
    Qf = q.astype(np.float32)
    Qf /= np.linalg.norm(Qf, axis=1, keepdims=True)
    rng = np.random.default_rng(1)
    overlaps = []
    for a in rng.choice(answers, 80, replace=False):
        full = np.argsort(-(Xn @ Xn[a]))[1:1001]
        red = np.argsort(-(Qf @ Qf[a]))[1:1001]
        overlaps.append([len(set(full[:k]) & set(red[:k])) / k for k in (10, 100, 1000)])
    print("overlap with full-dim top 10/100/1000:", np.round(np.mean(overlaps, axis=0), 3))


if __name__ == "__main__":
    main()
