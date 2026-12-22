"""COPY complete snapshot rows using the staging connection's transaction."""
from collections import defaultdict
import logging

from psycopg import sql
from psycopg.types.json import Jsonb
from sqlalchemy import JSON, String

from backend.services.e2e_trace import record_bulk_copy

LOGGER = logging.getLogger(__name__)


def copy_rows(session, model, rows):
    schema = session.info.get('snapshot_schema')
    if not schema:
        raise ValueError('COPY requires an isolated snapshot schema')
    table = model.__table__
    columns = {column.key: column for column in table.columns}
    max_lengths = {
        key: column.type.length
        for key, column in columns.items()
        if isinstance(column.type, String)
        and column.type.length is not None
        and not column.primary_key
        and not column.foreign_keys
    }
    # Preserve server defaults for omitted values, including nullable booleans.
    # Group rows by supplied columns rather than turning omissions into NULL.
    groups = defaultdict(list)
    for row in rows:
        unknown = row.keys() - columns.keys()
        if unknown:
            raise ValueError(f'Unknown columns for {table.name}: {sorted(unknown)}')
        keys = tuple(key for key in columns if key in row and not (
            row[key] is None and (columns[key].server_default is not None or columns[key].default is not None)))
        groups[keys].append(row)
    truncated_counts = defaultdict(int)
    connection = session.connection().connection.driver_connection
    with connection.cursor() as cursor:
        for keys, group in groups.items():
            statement = sql.SQL('COPY {}.{} ({}) FROM STDIN').format(
                sql.Identifier(schema), sql.Identifier(table.name),
                sql.SQL(', ').join(map(sql.Identifier, keys)))
            json_keys = {key for key in keys if isinstance(columns[key].type, JSON)}
            limited_keys = {key: max_lengths[key] for key in keys if key in max_lengths}
            with cursor.copy(statement) as copier:
                for row in group:
                    values = []
                    for key in keys:
                        value = row[key]
                        if key in json_keys and value is not None:
                            value = Jsonb(value)
                        elif key in limited_keys and isinstance(value, str) and len(value) > limited_keys[key]:
                            value = value[:limited_keys[key]]
                            truncated_counts[key] += 1
                        values.append(value)
                    # None is SQL NULL, as with none_as_null on the models, never JSON null.
                    copier.write_row(tuple(values))
    record_bulk_copy(table.name, sum(len(group) for group in groups.values()), schema=schema)
    for key, count in sorted(truncated_counts.items()):
        LOGGER.warning(
            'Truncated %d value(s) in %s.%s to %d characters to fit column schema',
            count, table.name, key, max_lengths[key],
        )
