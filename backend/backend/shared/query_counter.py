"""Lightweight SQLAlchemy-free query counter for N+1 regression tests."""
from contextlib import contextmanager


class QueryCounter:
    def __init__(self):
        self.queries: list[str] = []

    @property
    def count(self) -> int:
        return len(self.queries)

    def reset(self) -> None:
        self.queries.clear()


@contextmanager
def count_queries(db_module):
    """Wrap db_module.get_connection to count SQL statements executed inside the block."""
    counter = QueryCounter()
    orig_get_conn = db_module.get_connection

    class _CountingCursor:
        def __init__(self, inner):
            self._inner = inner

        def execute(self, sql, params=None):
            counter.queries.append(" ".join(str(sql).split()))
            return self._inner.execute(sql, params) if params is not None else self._inner.execute(sql)

        def executemany(self, sql, seq):
            counter.queries.append(" ".join(str(sql).split()))
            return self._inner.executemany(sql, seq)

        def __getattr__(self, name):
            return getattr(self._inner, name)

    class _CountingConn:
        def __init__(self, inner):
            self._inner = inner

        def __enter__(self):
            self._ctx = self._inner.__enter__()
            return self

        def __exit__(self, *args):
            return self._inner.__exit__(*args)

        def cursor(self, *args, **kwargs):
            return _CountingCursor(self._ctx.cursor(*args, **kwargs))

        def __getattr__(self, name):
            return getattr(self._ctx, name)

    def _wrapped(*args, **kwargs):
        return _CountingConn(orig_get_conn(*args, **kwargs))

    db_module.get_connection = _wrapped
    try:
        yield counter
    finally:
        db_module.get_connection = orig_get_conn
