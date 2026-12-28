"""Create the database, or upgrade an existing one to the latest schema."""

from stockout import config, database

if __name__ == "__main__":
    database.migrate()
    print(f"Database ready: {config.DATABASE_PATH}")
