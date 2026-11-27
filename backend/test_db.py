
from database import get_db_connection

try:
    connection = get_db_connection()

    if connection.is_connected():
        print("SUCCESS! Connected to BookLoop MySQL Database.")

        cursor = connection.cursor()
        cursor.execute("SHOW TABLES")

        print("\nBookLoop Tables:")

        for table in cursor.fetchall():
            print(table[0])

        cursor.close()
        connection.close()

except Exception as error:
    print("Database connection failed:")
    print(error)
