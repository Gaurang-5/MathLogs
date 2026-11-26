import asyncio
import hashlib
import json
from pathlib import Path
from typing import Any

from sqlalchemy import inspect, text
from sqlalchemy.engine import Connection
from sqlalchemy.schema import Column

from mathlogs.database import Database
from mathlogs.models import Base
from mathlogs.settings import load_settings

ROOT = Path(__file__).resolve().parents[2]
SCHEMA = "public"
ISOLATED = {
    "FeeRecord",
    "LearningRevision",
    "LearningSegment",
    "PlanSubscription",
    "PlanSubscriptionCharge",
}


def type_signature(data_type: Any) -> list[Any]:
    return [
        str(data_type),
        getattr(data_type, "precision", None),
        getattr(data_type, "timezone", None),
        getattr(data_type, "name", None),
        getattr(data_type, "enums", None),
    ]


def default_of(column: Column[Any]) -> str | None:
    default = column.server_default
    return str(default.arg) if default is not None and hasattr(default, "arg") else None


def describe(connection: Connection) -> dict[str, Any]:
    inspector = inspect(connection)
    tables = inspector.get_table_names(schema=SCHEMA)
    authored = {table.name for table in Base.metadata.tables.values()}
    inventory = []
    for name in tables:
        cols = inspector.get_columns(name, schema=SCHEMA)
        indexes = inspector.get_indexes(name, schema=SCHEMA)
        constraints = inspector.get_foreign_keys(name, schema=SCHEMA)
        primary = inspector.get_pk_constraint(name, schema=SCHEMA)
        status = "catalog only"
        if name in ISOLATED:
            status = "excluded from M1 mapping and writes"
        if name in authored:
            status = "verified ORM read projection"
            table = Base.metadata.tables[f"{SCHEMA}.{name}"]
            actual_by_name = {col["name"]: col for col in cols}
            for column in table.columns:
                actual = actual_by_name[column.name]
                assert type_signature(column.type) == type_signature(actual["type"]), (
                    name,
                    column.name,
                    type_signature(column.type),
                    type_signature(actual["type"]),
                )
                assert column.nullable == actual["nullable"], (name, column.name, "nullability")
                assert default_of(column) == actual["default"], (
                    name,
                    column.name,
                    default_of(column),
                    actual["default"],
                )
            assert [col.name for col in table.primary_key] == primary["constrained_columns"], name
            mapped_fks = {
                (
                    fk.name,
                    tuple(fk.column_keys),
                    tuple(elem.column.name for elem in fk.elements),
                    fk.referred_table.schema or SCHEMA,
                    fk.referred_table.name,
                    fk.onupdate,
                    fk.ondelete,
                )
                for fk in table.foreign_key_constraints
            }
            actual_fks = {
                (
                    fk["name"],
                    tuple(fk["constrained_columns"]),
                    tuple(fk["referred_columns"]),
                    fk["referred_schema"] or SCHEMA,
                    fk["referred_table"],
                    fk["options"].get("onupdate"),
                    fk["options"].get("ondelete"),
                )
                for fk in constraints
            }
            assert mapped_fks == actual_fks, (name, "foreign keys")
            assert {
                (idx.name, tuple(col.name for col in idx.columns), idx.unique)
                for idx in table.indexes
            } == {(idx["name"], tuple(idx["column_names"]), idx["unique"]) for idx in indexes}, (
                name,
                "indexes",
            )

        inventory.append(
            {
                "table": name,
                "status": status,
                "columns": [
                    {
                        "name": col["name"],
                        "type": type_signature(col["type"]),
                        "nullable": col["nullable"],
                        "default": col["default"],
                        "computed": col.get("computed"),
                    }
                    for col in cols
                ],
                "primaryKey": primary["constrained_columns"],
                "foreignKeys": constraints,
                "indexes": indexes,
                "checks": inspector.get_check_constraints(name, schema=SCHEMA),
            }
        )

    assert authored.issubset(tables), "Missing mapped table"
    assert ISOLATED.issubset(tables), "Missing deferred drift table"
    expected = {
        path.parent.name: hashlib.sha256(path.read_bytes()).hexdigest()
        for path in (ROOT / "server/prisma/migrations").glob("*/migration.sql")
    }
    history = dict(
        connection.execute(
            text("""
            SELECT migration_name, checksum FROM public."_prisma_migrations"
            WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
        """)
        )
        .tuples()
        .all()
    )
    assert expected == history, "Prisma migration ledger differs from source"
    return {
        "migrationsVerified": len(history),
        "relations": len(inventory),
        "mappedColumns": sum(len(table.columns) for table in Base.metadata.tables.values()),
        "mappedTables": sorted(authored),
        "relationsInventory": inventory,
    }


async def verify() -> dict[str, Any]:
    database = Database(load_settings())
    try:
        async with database.engine.connect() as connection:
            return await connection.run_sync(describe)
    finally:
        await database.close()


if __name__ == "__main__":
    print(json.dumps(asyncio.run(verify()), indent=2))
