# ruff: noqa: ASYNC221, ASYNC230, E402  (imports follow the env set-up: settings read it at import)
import asyncio
import json
import os
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

# Set up paths
REPO_ROOT = Path(__file__).resolve().parents[4]
ORCHESTRATOR_DIR = REPO_ROOT / "apps" / "orchestrator"
sys.path.insert(0, str(ORCHESTRATOR_DIR))

os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{ORCHESTRATOR_DIR / 'musestudio_dev.db'}"
os.environ["MEDIA_ROOT"] = str(ORCHESTRATOR_DIR / "storage" / "media")

from muse_orchestrator.core.config import settings
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import (
    QueueTaskState,
    ShotTakeRecord,
)
from muse_orchestrator.services.asset_storage import LocalAssetStorage
from muse_orchestrator.services.generation_queue import GenerationQueueService
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine


async def run_experiment():
    exp_dir = Path(__file__).resolve().parent
    results_path = exp_dir / "results.json"
    
    print(f"[{datetime.now().isoformat()}] Starting Conan Image-to-Video Experiment", flush=True)
    print(f"Orchestrator DB: {settings.database_url}", flush=True)
    print(f"Media Root: {settings.media_root}", flush=True)

    db_path = ORCHESTRATOR_DIR / "musestudio_dev.db"
    engine = create_async_engine(f"sqlite+aiosqlite:///{db_path}")
    Session = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)

    start_time = time.time()
    task_id = None
    
    async with Session() as session:
        repo = StudioRepository(session)
        shot = await repo.get_shot("sht_4f853279e6")
        if not shot:
            print("ERROR: Shot sht_4f853279e6 not found!", flush=True)
            return

        conn = await repo.get_connection("conn_874fe6e7")
        if not conn:
            print("ERROR: Connection conn_874fe6e7 not found!", flush=True)
            return

        print(f"Shot: {shot.id} - '{shot.title}'", flush=True)
        print(f"First Frame Asset ID: {shot.first_frame_asset_id}", flush=True)
        print(f"Continuity Mode: {shot.continuity_mode}", flush=True)
        print(f"Motion Prompt: {shot.motion_prompt[:120]}...", flush=True)

        # 1. Enqueue Task or find active task
        active_task = await GenerationQueueService.find_active_task(session, shot.id, "video")
        if active_task:
            print(f"Found active task: id={active_task.id}, state={active_task.state.value}", flush=True)
            task_id = active_task.id
        else:
            print("\n--- Enqueuing Shot Generation Task ---", flush=True)
            task, created = await GenerationQueueService.enqueue_shot_generation(
                db=session,
                shot=shot,
                conn=conn,
                task_type="video",
                model_id="muse-video",
                priority=10,
                force_retry=True,
            )
            task_id = task.id
            print(f"Task Enqueued: id={task.id}, created={created}, state={task.state.value}", flush=True)
            print(f"Idempotency Key: {task.idempotency_key}", flush=True)
            print(f"History Log: {task.history_log}", flush=True)

    # 2. Stepping & Polling Loop
    print("\n--- Starting Stepping & Polling Loop ---", flush=True)
    poll_count = 0
    terminal_states = {QueueTaskState.SUCCEEDED, QueueTaskState.FAILED, QueueTaskState.CANCELED}
    
    while True:
        poll_count += 1
        elapsed = time.time() - start_time
        async with Session() as session:
            task = await GenerationQueueService.step_task(session, task_id)
            print(
                f"[{datetime.now().strftime('%H:%M:%S')}] Step #{poll_count} ({elapsed:.1f}s): "
                f"state={task.state.value}, external_id={task.external_task_id}, "
                f"polls={task.poll_count}, next_delay={task.next_poll_delay_seconds:.1f}s",
                flush=True,
            )

            if task.state == QueueTaskState.AWAITING_INPUT:
                print(f"ALERT: Task is AWAITING_INPUT! Details: {task.history_log[-1]}", flush=True)

            if task.state in terminal_states:
                final_state = task.state.value
                result_asset_id = task.result_asset_id
                take_id = task.take_id
                error_msg = task.error_message_redacted
                error_cat = task.error_category
                history = list(task.history_log or [])
                break

            delay = max(2.0, min(float(task.next_poll_delay_seconds or 5.0), 10.0))

        await asyncio.sleep(delay)

    total_duration = time.time() - start_time
    print(f"\nTask reached terminal state: {final_state} in {total_duration:.1f}s", flush=True)

    # 3. Post-processing & Verification
    exp_results = {
        "task_id": task_id,
        "final_state": final_state,
        "total_duration_seconds": round(total_duration, 2),
        "poll_count": poll_count,
        "shot_id": "sht_4f853279e6",
        "input_first_frame_asset_id": "ast_2dafc74455",
        "history_log": history,
        "error_category": error_cat,
        "error_message": error_msg,
        "result_asset_id": result_asset_id,
        "take_id": take_id,
    }

    if final_state == QueueTaskState.SUCCEEDED.value:
        async with Session() as session:
            repo = StudioRepository(session)
            asset = await repo.get_asset(result_asset_id)
            take = await session.get(ShotTakeRecord, take_id)
            
            storage = LocalAssetStorage(settings.media_root)
            video_path = storage.resolve_safe_path(asset.storage_rel_path)
            print(f"Generated Video Path: {video_path}", flush=True)
            print(f"Video Size: {asset.size_bytes} bytes, sha256={asset.sha256}", flush=True)
            print(f"Take ID: {take.id}, Take Number: {take.take_number}, Is Selected: {take.is_selected}", flush=True)
            print(f"Take First Frame Asset ID: {take.first_frame_asset_id}", flush=True)
            print(f"Take Last Frame Asset ID: {take.last_frame_asset_id}", flush=True)

            # ffprobe inspection
            ffprobe_cmd = [
                "/Users/khainq/homebrew/bin/ffprobe",
                "-v", "quiet",
                "-print_format", "json",
                "-show_format",
                "-show_streams",
                str(video_path),
            ]
            probe_out = subprocess.check_output(ffprobe_cmd, text=True)
            probe_data = json.loads(probe_out)
            exp_results["ffprobe"] = probe_data

            v_stream = next((s for s in probe_data.get("streams", []) if s.get("codec_type") == "video"), None)
            if v_stream:
                print(
                    f"FFprobe Video: codec={v_stream.get('codec_name')}, "
                    f"resolution={v_stream.get('width')}x{v_stream.get('height')}, "
                    f"fps={v_stream.get('r_frame_rate')}, duration={probe_data.get('format', {}).get('duration')}s",
                    flush=True,
                )

            # Extract frames for visual analysis
            first_frame_out = exp_dir / "gen_first_frame.jpg"
            last_frame_out = exp_dir / "gen_last_frame.jpg"
            strip_out = exp_dir / "motion_strip.jpg"

            # 1st frame
            subprocess.run([
                "/Users/khainq/homebrew/bin/ffmpeg", "-y", "-v", "error",
                "-ss", "0.0", "-i", str(video_path), "-vframes", "1", str(first_frame_out)
            ], check=True)

            # last frame
            dur_f = float(probe_data.get("format", {}).get("duration", 5.0))
            last_time = max(0.0, dur_f - 0.1)
            subprocess.run([
                "/Users/khainq/homebrew/bin/ffmpeg", "-y", "-v", "error",
                "-ss", str(last_time), "-i", str(video_path), "-vframes", "1", str(last_frame_out)
            ], check=True)

            # Motion contact strip: 5 frames at 0s, 1s, 2s, 3s, 4s
            subprocess.run([
                "/Users/khainq/homebrew/bin/ffmpeg", "-y", "-v", "error",
                "-i", str(video_path),
                "-filter_complex", "fps=1,scale=480:-1,tile=5x1",
                str(strip_out)
            ], check=True)

            print(f"Extracted first frame: {first_frame_out}", flush=True)
            print(f"Extracted last frame: {last_frame_out}", flush=True)
            print(f"Extracted motion strip: {strip_out}", flush=True)

            exp_results["artifacts"] = {
                "first_frame": str(first_frame_out),
                "last_frame": str(last_frame_out),
                "motion_strip": str(strip_out),
            }

    with open(results_path, "w", encoding="utf-8") as f:
        json.dump(exp_results, f, indent=2, ensure_ascii=False)
    print(f"\nResults saved to: {results_path}", flush=True)

    await engine.dispose()


if __name__ == "__main__":
    asyncio.run(run_experiment())
