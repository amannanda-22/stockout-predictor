from alembic import context

from stockout.database import engine, metadata

connectable = engine(context.config.attributes.get("database_path"))
with connectable.connect() as connection:
    context.configure(connection=connection, target_metadata=metadata, render_as_batch=True)
    with context.begin_transaction():
        context.run_migrations()
