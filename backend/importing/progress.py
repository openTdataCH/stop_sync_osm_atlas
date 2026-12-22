"""Optional structured progress around application-owned import work.

The events carry no progress schema version: the pipeline that receives them stamps its own.
"""
from __future__ import annotations

from contextlib import contextmanager
import logging
import os
import time

from backend.services.e2e_trace import record_pipeline_stage, trace_context


def report(callback, *args):
    """Progress delivery cannot change the outcome of a database transaction."""
    if callback is not None:
        try:
            callback(*args)
        except Exception:
            logging.getLogger(__name__).exception("Could not report import progress")


@contextmanager
def progress_stage(stage_id, callback=None):
    started = time.perf_counter()

    def emit(event, **extra):
        report(callback, {
                "event": event,
                "stage_id": stage_id,
                "seconds": round(time.perf_counter() - started, 3),
                **extra,
            })

    phase = stage_id.split(".", 1)[0]
    emit("stage_started")
    with trace_context(workflow=os.getenv("E2E_WORKFLOW") or None, step=f"import.{stage_id}"):
        try:
            yield
        except BaseException as exc:
            record_pipeline_stage(stage_id, phase, round(time.perf_counter() - started, 3))
            emit("stage_failed", error=str(exc))
            raise
        else:
            record_pipeline_stage(stage_id, phase, round(time.perf_counter() - started, 3))
            emit("stage_finished")
