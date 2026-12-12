"""Deterministic subsets that fit the GPU time and the hosted-model budget. Selection is by sha256 order, never by result."""
import argparse
import collections
import hashlib
import json
from pathlib import Path


def sha(text):
    return hashlib.sha256(text.encode()).hexdigest()


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--data", required=True, help="folder with train.jsonl and steps_heldout.jsonl")
    p.add_argument("--train-chats", type=int, default=600)
    p.add_argument("--train-max-chars", type=int, default=22000)
    p.add_argument("--hosted-chars", type=int, default=4_500_000, help="held-out step characters for the hosted arm")
    p.add_argument("--qwen-chars", type=int, default=9_000_000, help="held-out step characters for the Qwen arms")
    a = p.parse_args()
    data = Path(a.data)
    train = sorted((line for line in open(data / "train.jsonl") if len(line) <= a.train_max_chars), key=sha)[:a.train_chats]
    (data / "train_sub.jsonl").write_text("".join(train))
    lines = [line for line in open(data / "steps_heldout.jsonl")]
    chats = collections.defaultdict(list)
    for line in lines:
        step = json.loads(line)
        chats[step["id"]].append(len(json.dumps(step["messages"])) + len(json.dumps(step["tools"])))
    total, hosted, qwen = 0, set(), set()
    for chat in sorted(chats, key=sha):
        total += sum(chats[chat])
        if total > a.qwen_chars:
            break
        qwen.add(chat)
        if total <= a.hosted_chars:
            hosted.add(chat)
    manifest = {"train_chats": len(train), "train_max_chars": a.train_max_chars,
                "train_sub_sha256": sha("".join(train))}
    for name, keep in (("hosted", hosted), ("qwen", qwen)):
        chosen = [line for line in lines if json.loads(line)["id"] in keep]
        (data / f"steps_{name}.jsonl").write_text("".join(chosen))
        manifest[name] = {"chats": len(keep), "steps": len(chosen), "sha256": sha("".join(chosen)),
                          "by_kind": dict(collections.Counter(json.loads(line)["kind"] for line in chosen))}
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    main()
