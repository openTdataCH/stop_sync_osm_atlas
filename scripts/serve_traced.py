#!/usr/bin/env python3
"""Run the Flask review app in single-process traced mode for E2E coverage & data-flow capture.

Unlike Gunicorn's forked workers, a single-process Werkzeug WSGI server flushes
coverage.py dynamic contexts cleanly on SIGTERM without losing lines or mixing
concurrent requests across workflows.
"""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import signal
import sys
import threading

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--port', type=int, default=5001)
    parser.add_argument('--trace-dir', type=Path, required=True)
    parser.add_argument('--coverage-file', type=Path, default=None)
    args = parser.parse_args()

    trace_dir = args.trace_dir.resolve()
    trace_dir.mkdir(parents=True, exist_ok=True)
    os.environ['E2E_TRACE'] = '1'
    os.environ['E2E_TRACE_DIR'] = str(trace_dir)
    os.environ.setdefault('RATELIMIT_ENABLED', 'false')

    cov = None
    if args.coverage_file is not None:
        import coverage

        args.coverage_file.parent.mkdir(parents=True, exist_ok=True)
        if args.coverage_file.exists():
            args.coverage_file.unlink()
        cov = coverage.Coverage(
            branch=True,
            source=['backend'],
            data_file=str(args.coverage_file),
        )
        cov.erase()
        cov.start()

    from werkzeug.serving import make_server
    from backend.app import create_app

    app = create_app()
    server = make_server(args.host, args.port, app, threaded=False)

    def _shutdown(_signum, _frame):
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, _shutdown)
    signal.signal(signal.SIGINT, _shutdown)

    try:
        server.serve_forever()
    finally:
        server.server_close()
        if cov is not None:
            cov.stop()
            cov.save()


if __name__ == '__main__':
    main()
