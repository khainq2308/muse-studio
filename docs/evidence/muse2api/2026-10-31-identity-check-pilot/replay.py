"""Replay of run.py with the fixed code: the recorded stage-A descriptions are answered again from
calls.json (no new description), only the text comparisons are asked anew (their prompt changed).

Usage (from apps/orchestrator): python replay.py DIR  -> DIR/results_replay.json, DIR/calls_replay.json
"""
import asyncio
import json
import sys
from pathlib import Path

HERE = Path(sys.argv[1])
sys.argv = [sys.argv[0], str(HERE / "replay")]
RECORDED = [c["reply"] for c in json.loads((HERE / "calls.json").read_text()) if c["prompt"].startswith("Look at this anime frame")]

import importlib.util  # noqa: E402

spec = importlib.util.spec_from_file_location("pilot_run", HERE / "run.py")
run = importlib.util.module_from_spec(spec)
real_recorder = None


class Replayer:
    def __init__(self, provider) -> None:
        self.provider = provider

    async def chat_completion(self, messages, model, *, timeout=None):
        content = messages[-1]["content"]
        text = content if isinstance(content, str) else next(c["text"] for c in content if c["type"] == "text")
        if text.startswith("Look at this anime frame"):
            return RECORDED.pop(0)
        return await self.provider.chat_completion(messages, model, timeout=timeout)


source = (HERE / "run.py").read_text().replace("asyncio.run(main())", "")
namespace: dict = {"__name__": "pilot_run"}
exec(compile(source, str(HERE / "run.py"), "exec"), namespace)
original = namespace["Recorder"]


class ReplayRecorder(original):
    def __init__(self, provider) -> None:
        super().__init__(Replayer(provider))


namespace["Recorder"] = ReplayRecorder
asyncio.run(namespace["main"]())
print("descriptions left unused:", len(RECORDED))
