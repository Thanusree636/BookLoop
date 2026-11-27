
import mysql.connector
from dotenv import load_dotenv
import os
from pathlib import Path

# Load environment variables
load_dotenv(Path(__file__).resolve().parent / ".env")

def get_db_connection():
    connection = mysql.connector.connect(
        host=os.getenv("DB_HOST"),
        user=os.getenv("DB_USER"),
        password=os.getenv("DB_PASSWORD"),
        database=os.getenv("DB_NAME"),
        port=int(os.getenv("DB_PORT", 3306))
    )

    return connection
