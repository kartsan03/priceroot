"""Colab L4: install, check template, train, then predict base and adapter. No API keys."""
import argparse
import contextlib
import json
import re
import subprocess
import sys
import time
from pathlib import Path

MODEL = "Qwen/Qwen3-4B-Instruct-2507"
PACKAGES = ["torch==2.8.0", "torchvision==0.23.0", "torchaudio==2.8.0", "transformers==4.56.2", "accelerate==1.10.1",
            "peft==0.17.1", "bitsandbytes==0.47.0"]


def parse_tool_calls(text):
    """Parse Qwen's native XML-delimited JSON; never guess or repair broken calls."""
    text = re.sub(r"(<\|im_end\|>|<\|endoftext\|>)\s*$", "", text)  # end-of-turn token from decoding with special tokens
    visible = text
    if "<think>" in visible:
        if "</think>" not in visible:
            return {"role": "assistant", "content": text}
        visible = visible.rsplit("</think>", 1)[1]
    content = re.sub(r"<tool_call>.*?</tool_call>", "", visible, flags=re.S).strip()
    if "<tool_call" in content or "</tool_call" in content:
        return {"role": "assistant", "content": text}
    calls = []
    for i, body in enumerate(re.findall(r"<tool_call>\s*(.*?)\s*</tool_call>", visible, re.S)):
        try:
            call = json.loads(body)
            if not isinstance(call, dict) or set(call) != {"name", "arguments"} or not isinstance(call["name"], str):
                raise ValueError("Invalid native call")
            args = call["arguments"]
            if not isinstance(args, (dict, str)):
                raise ValueError("Invalid native arguments")
            calls.append({"id": f"qwen_{i}", "type": "function", "function": {
                "name": call["name"], "arguments": args if isinstance(args, str) else json.dumps(args, ensure_ascii=False)}})
        except (ValueError, TypeError):
            return {"role": "assistant", "content": text}
    return {"role": "assistant", "content": content or None, **({"tool_calls": calls} if calls else {})}


def rows(path):
    with open(path) as f:
        return [json.loads(line) for line in f if line.strip()]


def messages_for_template(messages):
    result = json.loads(json.dumps(messages))
    for m in result:
        m["content"] = m.get("content") or ""
        for call in m.get("tool_calls", []):
            if isinstance(call["function"]["arguments"], str):
                call["function"]["arguments"] = json.loads(call["function"]["arguments"])
    return result


def render(tokenizer, messages, tools, generation=False):
    return tokenizer.apply_chat_template(messages_for_template(messages), tools=tools, tokenize=False,
                                         add_generation_prompt=generation, enable_thinking=False)


def template_check(tokenizer, example):
    text = render(tokenizer, example["messages"], example["tools"])
    assert "<tool_call>" in text and "<tool_response>" in text, "Template lost tools/results"
    for m in example["messages"]:
        for call in m.get("tool_calls", []):
            assert call["function"]["name"] in text
    print(text, flush=True)
    print("Template check passed; tokens:", len(tokenizer.encode(text, add_special_tokens=False)))


def assistant_example(tokenizer, example, max_length):
    messages, tools = example["messages"], example["tools"]
    text = render(tokenizer, messages, tools)
    encoded = tokenizer(text, add_special_tokens=False, return_offsets_mapping=True)
    if len(encoded["input_ids"]) > max_length:
        return None  # Do not silently truncate away the finish target.
    spans = []
    for i, message in enumerate(messages):
        if message["role"] != "assistant":
            continue
        before = render(tokenizer, messages[:i], tools, generation=True)
        through = render(tokenizer, messages[:i + 1], tools)
        assert through.startswith(before) and text.startswith(through), "Template prefix changed; review masking"
        spans.append((len(before), len(through)))
    labels = [token if any(a >= start and b <= end and b > a for start, end in spans) else -100
              for token, (a, b) in zip(encoded["input_ids"], encoded.pop("offset_mapping"))]
    assert any(label != -100 for label in labels), "No assistant tokens"
    return {**encoded, "labels": labels}


def load_model(name):
    import torch
    from transformers import AutoModelForCausalLM, BitsAndBytesConfig
    assert torch.cuda.is_available(), "Select a Colab L4 GPU runtime"
    print("GPU:", torch.cuda.get_device_name(), flush=True)
    return AutoModelForCausalLM.from_pretrained(name, device_map="auto", torch_dtype=torch.bfloat16,
        quantization_config=BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4",
            bnb_4bit_compute_dtype=torch.bfloat16, bnb_4bit_use_double_quant=True), attn_implementation="sdpa")


def train(args, tokenizer):
    import torch
    from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
    from transformers import Trainer, TrainingArguments, set_seed
    set_seed(7)
    examples = rows(args.train)
    template_check(tokenizer, next(e for e in examples if any(m["role"] == "tool" for m in e["messages"])))
    dataset = [x for e in examples if (x := assistant_example(tokenizer, e, args.max_length)) is not None]
    print(f"Training {len(dataset)} chats; excluded {len(examples) - len(dataset)} over length {args.max_length}", flush=True)
    assert dataset, "No complete chats fit; review max length before training"
    model = prepare_model_for_kbit_training(load_model(args.model), use_gradient_checkpointing=True)
    model.config.use_cache = False
    model = get_peft_model(model, LoraConfig(r=16, lora_alpha=32, lora_dropout=0.05, bias="none",
        task_type="CAUSAL_LM", target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"]))
    model.print_trainable_parameters()

    def collate(batch):
        width = max(len(x["input_ids"]) for x in batch)
        return {k: torch.tensor([x[k] + [pad] * (width - len(x[k])) for x in batch])
                for k, pad in [("input_ids", tokenizer.pad_token_id), ("attention_mask", 0), ("labels", -100)]}

    class AssistantLoss(Trainer):
        # Logits only where a label follows: a full 8k x 152k-vocab logits tensor does not fit an L4 next to the model.
        def compute_loss(self, model, inputs, return_outputs=False, num_items_in_batch=None):
            target = inputs.pop("labels")[0, 1:]
            keep = (target != -100).nonzero().squeeze(-1)
            logits = model(**inputs, logits_to_keep=keep).logits[0].float()
            return torch.nn.functional.cross_entropy(logits, target[keep])

    trainer = AssistantLoss(model=model, train_dataset=dataset, data_collator=collate,
        args=TrainingArguments(output_dir=args.adapter, num_train_epochs=args.epochs, per_device_train_batch_size=1,
            gradient_accumulation_steps=8, gradient_checkpointing=True, bf16=True, learning_rate=2e-4,
            warmup_ratio=0.03, optim="paged_adamw_8bit", logging_steps=5, save_strategy="no", report_to="none", seed=7))
    trainer.model_accepts_loss_kwargs = False  # per-chat mean loss; Trainer averages over accumulation steps
    trainer.train()
    model.save_pretrained(args.adapter)
    tokenizer.save_pretrained(args.adapter)
    Path(args.adapter, "g6_training.json").write_text(json.dumps({"model": args.model, "packages": PACKAGES,
        "max_length": args.max_length, "chats": len(dataset), "excluded_length": len(examples) - len(dataset),
        "epochs": args.epochs, "r": 16, "seed": 7}, indent=2))


def predict_steps(args, tokenizer):
    import torch
    from peft import PeftModel
    steps = rows(args.steps)
    # One 4-bit load; base = the same weights with the adapter switched off. Both arms run per step, so a cut-off run
    # still leaves paired predictions on the same steps.
    model = PeftModel.from_pretrained(load_model(args.model), args.adapter).eval()
    arms, done, files, written = ("adapter", "base"), {}, {}, {}
    for arm in arms:
        path = Path(args.out) / f"{arm}.jsonl"
        path.parent.mkdir(parents=True, exist_ok=True)
        previous = rows(path) if path.exists() else []
        done[arm] = {(p["id"], p["step"]) for p in previous}
        assert len(done[arm]) == len(previous), "Duplicate saved predictions"
        assert done[arm] <= {(s["id"], s["step"]) for s in steps}, "Prediction ids do not match steps"
        files[arm], written[arm] = path.open("a"), 0
    for step in steps:
        for arm in arms:
            if (step["id"], step["step"]) in done[arm] or args.limit is not None and written[arm] >= args.limit:
                continue
            prompt = render(tokenizer, step["messages"], step["tools"], generation=True)
            tokens = tokenizer(prompt, return_tensors="pt", add_special_tokens=False).to(model.device)
            raw, error = "", None
            torch.cuda.synchronize()
            start = time.perf_counter()
            if tokens.input_ids.shape[1] > args.max_length:
                error = "context exceeds max_length; no truncation"
            else:
                with torch.inference_mode(), (contextlib.nullcontext() if arm == "adapter" else model.disable_adapter()):
                    generated = model.generate(**tokens, do_sample=False, max_new_tokens=512, pad_token_id=tokenizer.pad_token_id)
                raw = tokenizer.decode(generated[0, tokens.input_ids.shape[1]:], skip_special_tokens=False)
            message = parse_tool_calls(raw)
            torch.cuda.synchronize()
            prediction = {"id": step["id"], "step": step["step"], "message": message,
                          "latency_ms": (time.perf_counter() - start) * 1000, "raw_text": raw}
            if error:
                prediction["error"] = error
            files[arm].write(json.dumps(prediction, ensure_ascii=False) + "\n")
            files[arm].flush()
            written[arm] += 1
    for arm in arms:
        files[arm].close()
        print(arm, "wrote", written[arm], "steps; skipped", len(done[arm]), flush=True)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("command", choices=["install", "check", "train", "predict"])
    p.add_argument("--model", default=MODEL)
    p.add_argument("--train", default="g6/data/train.jsonl")
    p.add_argument("--steps", default="g6/data/steps_heldout.jsonl")
    p.add_argument("--adapter", default="g6/adapter")
    p.add_argument("--out", default="g6/predictions")
    p.add_argument("--max-length", type=int, default=4096)
    p.add_argument("--epochs", type=int, default=2)
    p.add_argument("--limit", type=int)
    args = p.parse_args()
    if args.max_length <= 0 or args.limit is not None and args.limit < 0:
        p.error("max-length must be positive and limit must be nonnegative")
    if args.command == "install":
        subprocess.check_call([sys.executable, "-m", "pip", "install", *PACKAGES])
        return
    from transformers import AutoTokenizer
    tokenizer = AutoTokenizer.from_pretrained(args.model, use_fast=True)
    tokenizer.pad_token = tokenizer.pad_token or tokenizer.eos_token
    if args.command == "check":
        template_check(tokenizer, next(e for e in rows(args.train) if any(m["role"] == "tool" for m in e["messages"])))
    elif args.command == "train":
        train(args, tokenizer)
    else:
        predict_steps(args, tokenizer)


if __name__ == "__main__":
    main()
