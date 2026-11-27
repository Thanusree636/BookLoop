from flask import Flask, jsonify, request, session
from flask_cors import CORS
from werkzeug.security import generate_password_hash, check_password_hash
from database import get_db_connection
from flask import redirect, send_from_directory
import mysql.connector
import os
import uuid
import secrets
from PIL import Image
from werkzeug.utils import secure_filename
from flask import send_from_directory
from flask import redirect, send_from_directory
from functools import wraps
from flask import request, session
from flask_socketio import SocketIO, emit, join_room, leave_room
import hashlib
import random
from datetime import datetime, timedelta
import smtplib
from email.message import EmailMessage
SENDER_EMAIL = os.getenv("BOOKLOOP_EMAIL")
SENDER_PASSWORD = os.getenv("BOOKLOOP_EMAIL_PASSWORD")
def send_email_otp(receiver_email, otp):

    if not SENDER_EMAIL or not SENDER_PASSWORD:
        raise ValueError("Gmail credentials are not configured.")

    message = EmailMessage()

    message["Subject"] = "BookLoop - Email Verification OTP"
    message["From"] = SENDER_EMAIL
    message["To"] = receiver_email

    message.set_content(f"""
Hello!

Welcome to BookLoop!

Your email verification OTP is:

{otp}

This OTP is valid for 5 minutes.

Please do not share this OTP with anyone.

Your privacy matters to us. Your contact details are used
for account verification and security.

If you did not request this OTP, please ignore this email.

Regards,
BookLoop Team
""")

    with smtplib.SMTP_SSL("smtp.gmail.com", 465) as server:
        server.login(SENDER_EMAIL, SENDER_PASSWORD)
        server.send_message(message)

    return True

def generate_otp():
    return f"{secrets.randbelow(1000000):06d}"


def hash_otp(otp):
    return generate_password_hash(otp)


def verify_otp(entered_otp, stored_hash):
    if not stored_hash:
        return False

    return check_password_hash(stored_hash, entered_otp)
# =====================================================
# FLASK APP CONFIGURATION
# =====================================================

app = Flask(__name__)
socketio = SocketIO(
    app,
    cors_allowed_origins=None,
    manage_session=False
)
CORS(
    app,
    origins=[
        "http://127.0.0.1:5501",
        "http://127.0.0.2:5501"
    ],
    supports_credentials=True
)

app.config["SECRET_KEY"] = os.getenv("FLASK_SECRET_KEY")

if not app.config["SECRET_KEY"]:
    raise RuntimeError("FLASK_SECRET_KEY is missing from backend/.env")

# Session cookie security
app.config["SESSION_COOKIE_HTTPONLY"] = True
app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
app.config["SESSION_COOKIE_SECURE"] = False  # Local development only
app.config["PERMANENT_SESSION_LIFETIME"] = 60 * 60 * 12  # 12 hours

UPLOAD_FOLDER = os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    "uploads"
)

os.makedirs(UPLOAD_FOLDER, exist_ok=True)

app.config["UPLOAD_FOLDER"] = UPLOAD_FOLDER
EXCHANGE_PHOTO_FOLDER = os.path.join(
    UPLOAD_FOLDER,
    "exchange_photos"
)

os.makedirs(EXCHANGE_PHOTO_FOLDER, exist_ok=True)

CREDIT_COST = 5
WELCOME_CREDITS = 10



# =====================================================
# HELPER FUNCTIONS
# =====================================================
def login_required(require_csrf=False):

    def decorator(view_function):

        @wraps(view_function)
        def wrapper(*args, **kwargs):

            user_id = session.get("user_id")

            if not user_id:
                return jsonify({
                    "error": "Authentication required. Please log in."
                }), 401

            if require_csrf:

                csrf_token = request.headers.get("X-CSRF-Token")

                if not csrf_token or not secrets.compare_digest(
                    csrf_token,
                    session.get("csrf_token", "")
                ):
                    return jsonify({
                        "error": "Invalid CSRF token."
                    }), 403

            return view_function(*args, **kwargs)

        return wrapper

    return decorator

def release_credit_hold(cursor, requester_id, request_type):
    """Release reserved credits when a Credit Exchange ends unsuccessfully."""

    if request_type == "Credit Exchange":
        cursor.execute("""
            UPDATE credits
            SET reserved_balance = GREATEST(reserved_balance - %s, 0)
            WHERE user_id = %s
        """, (CREDIT_COST, requester_id))


def ensure_credit_account(cursor, user_id):
    """Ensure every user has a credit account."""

    cursor.execute("""
        INSERT IGNORE INTO credits (user_id, balance, reserved_balance)
        VALUES (%s, 0, 0)
    """, (user_id,))



def get_exchange_chat_access(cursor, request_id, user_id):
    """Verify exchange participants and determine whether chat is locked."""

    cursor.execute("""
        SELECT
            er.request_id,
            er.requester_id,
            er.requested_book_id,
            er.offered_book_id,
            er.request_type,
            er.status,
            b.user_id AS owner_id,

            CASE
                WHEN er.status != 'Accepted' THEN 1

                WHEN (
                    SELECT COUNT(*)
                    FROM exchange_deliveries d
                    WHERE d.request_id = er.request_id
                ) = CASE
                    WHEN er.request_type = 'Direct Swap' THEN 2
                    ELSE 1
                END

                AND (
                    SELECT COUNT(*)
                    FROM exchange_deliveries d
                    WHERE d.request_id = er.request_id
                      AND d.delivery_status = 'Confirmed'
                ) = CASE
                    WHEN er.request_type = 'Direct Swap' THEN 2
                    ELSE 1
                END
                THEN 1

                ELSE 0
            END AS chat_locked

        FROM exchange_requests er

        JOIN books b
            ON er.requested_book_id = b.book_id

        WHERE er.request_id = %s
          AND er.status IN ('Accepted', 'Completed')
          AND (
              er.requester_id = %s
              OR b.user_id = %s
          )

        LIMIT 1
    """, (request_id, user_id, user_id))

    return cursor.fetchone()


# =====================================================
# EXCHANGE BOOK PHOTO VERIFICATION - UPLOAD API
# =====================================================


@app.route(
    "/api/exchange-requests/<int:request_id>/photos",
    methods=["POST"]
)
@login_required(require_csrf=True)
def upload_exchange_book_photos(request_id):

    user_id = session["user_id"]

    book_id = request.form.get("book_id", type=int)

    if not book_id:
        return jsonify({
            "error": "Book ID is required."
        }), 400

    photo_fields = {
        "Front": "photo_front",
        "Back": "photo_back",
        "Spine": "photo_spine",
        "Inside": "photo_inside"
    }

    uploaded_files = {}

    for photo_type, field_name in photo_fields.items():

        photo = request.files.get(field_name)

        if not photo or not photo.filename:
            return jsonify({
                "error": f"{photo_type} photo is required."
            }), 400

        uploaded_files[photo_type] = photo

    connection = None
    cursor = None
    saved_files = []
    old_files = []

    try:

        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        connection.start_transaction()

        # Verify accepted exchange and identify participants
        cursor.execute("""
            SELECT
                er.request_id,
                er.request_type,
                er.requested_book_id,
                er.offered_book_id,
                er.requester_id,
                b.user_id AS owner_id

            FROM exchange_requests er

            JOIN books b
                ON er.requested_book_id = b.book_id

            WHERE er.request_id = %s
              AND er.status = 'Accepted'

            FOR UPDATE
        """, (request_id,))

        exchange = cursor.fetchone()

        if not exchange:
            connection.rollback()
            return jsonify({
                "error": "Accepted exchange not found."
            }), 404

        # Determine which book this participant can upload photos for
        if (
            user_id == exchange["owner_id"]
            and book_id == exchange["requested_book_id"]
        ):

            expected_uploader = exchange["owner_id"]

        elif (
            exchange["request_type"] == "Direct Swap"
            and user_id == exchange["requester_id"]
            and book_id == exchange["offered_book_id"]
        ):

            # Verify that the offered book belongs to the requester
            cursor.execute("""
                SELECT book_id
                FROM books
                WHERE book_id = %s
                  AND user_id = %s
            """, (book_id, user_id))

            offered_book = cursor.fetchone()

            if not offered_book:
                connection.rollback()
                return jsonify({
                    "error": "You do not own this offered book."
                }), 403

            expected_uploader = exchange["requester_id"]

        else:

            connection.rollback()
            return jsonify({
                "error": "You are not authorized to upload photos for this book."
            }), 403

        # PREVENT RE-UPLOAD AFTER ALL FOUR PHOTOS ARE SAVED
        cursor.execute("""
            SELECT COUNT(*) AS photo_count
            FROM exchange_book_photos
            WHERE request_id = %s
              AND book_id = %s
              AND uploader_id = %s
        """, (
            request_id,
            book_id,
            expected_uploader
        ))

        existing_photos = cursor.fetchone()

        if existing_photos["photo_count"] >= 4:

            connection.rollback()

            return jsonify({
                "error": (
                    "All four verification photos have already "
                    "been uploaded. They cannot be replaced."
                )
            }), 409

        # Validate all four image files before saving
        allowed_formats = {
            "JPEG": ".jpg",
            "PNG": ".png",
            "WEBP": ".webp"
        }

        validated_photos = {}

        for photo_type, photo in uploaded_files.items():

            try:

                # Maximum 5 MB per photo
                photo.stream.seek(0, os.SEEK_END)
                file_size = photo.stream.tell()
                photo.stream.seek(0)

                if file_size == 0 or file_size > 5 * 1024 * 1024:
                    connection.rollback()
                    return jsonify({
                        "error": (
                            f"{photo_type} photo must be "
                            "between 1 byte and 5 MB."
                        )
                    }), 400

                image = Image.open(photo.stream)

                image_format = image.format

                if image_format not in allowed_formats:
                    connection.rollback()
                    return jsonify({
                        "error": (
                            f"{photo_type} photo must be JPG, "
                            "PNG or WEBP."
                        )
                    }), 400

                image.verify()

                photo.stream.seek(0)

                validated_photos[photo_type] = (
                    photo,
                    allowed_formats[image_format]
                )

            except Exception:

                connection.rollback()
                return jsonify({
                    "error": f"{photo_type} is not a valid image."
                }), 400

        # Save validated photos and update MySQL records
        for photo_type, (photo, extension) in validated_photos.items():

            filename = f"{uuid.uuid4().hex}{extension}"

            file_path = os.path.join(
                EXCHANGE_PHOTO_FOLDER,
                filename
            )

            # Find an existing photo in case an earlier
            # incomplete upload needs to be completed
            cursor.execute("""
                SELECT image_path
                FROM exchange_book_photos
                WHERE request_id = %s
                  AND book_id = %s
                  AND photo_type = %s
            """, (
                request_id,
                book_id,
                photo_type
            ))

            existing_photo = cursor.fetchone()

            if existing_photo:
                old_files.append(existing_photo["image_path"])

            photo.stream.seek(0)
            photo.save(file_path)

            saved_files.append(file_path)

            # Insert or update an incomplete photo set
            cursor.execute("""
                INSERT INTO exchange_book_photos (
                    request_id,
                    book_id,
                    uploader_id,
                    photo_type,
                    image_path
                )
                VALUES (%s, %s, %s, %s, %s)

                ON DUPLICATE KEY UPDATE
                    uploader_id = VALUES(uploader_id),
                    image_path = VALUES(image_path),
                    uploaded_at = CURRENT_TIMESTAMP
            """, (
                request_id,
                book_id,
                expected_uploader,
                photo_type,
                filename
            ))

        connection.commit()

        # Delete replaced files only after successful database commit
        for old_filename in old_files:

            if old_filename:

                old_path = os.path.join(
                    EXCHANGE_PHOTO_FOLDER,
                    os.path.basename(old_filename)
                )

                if os.path.isfile(old_path):
                    os.remove(old_path)

        return jsonify({
            "message": "All four book photos uploaded successfully!",
            "request_id": request_id,
            "book_id": book_id,
            "uploaded_photos": list(photo_fields.keys())
        }), 200

    except Exception as error:

        if connection:
            connection.rollback()

        # Remove newly saved files if the operation failed
        for file_path in saved_files:

            if os.path.isfile(file_path):
                os.remove(file_path)

        print("Exchange photo upload error:", error)

        return jsonify({
            "error": "Unable to upload book verification photos."
        }), 500

    finally:

        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()


# =====================================================
# EXCHANGE BOOK PHOTO VERIFICATION - VIEW PHOTOS
# =====================================================


@app.route(
    "/api/exchange-requests/<int:request_id>/photos",
    methods=["GET"]
)
@login_required()
def get_exchange_book_photos(request_id):

    user_id = session["user_id"]

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        # Verify exchange participant
        cursor.execute("""
            SELECT
                er.request_id,
                er.request_type,
                er.requested_book_id,
                er.offered_book_id,
                er.requester_id,
                er.status AS exchange_status,
                b.user_id AS owner_id
            FROM exchange_requests er
            JOIN books b
                ON er.requested_book_id = b.book_id
            WHERE er.request_id = %s
              AND er.status IN ('Accepted', 'Completed')
              AND (
                  er.requester_id = %s
                  OR b.user_id = %s
              )
        """, (request_id, user_id, user_id))

        exchange = cursor.fetchone()

        if not exchange:
            return jsonify({
                "error": "You are not authorized to view these photos."
            }), 403

        # Determine books requiring verification
        required_books = [
            {
                "book_id": exchange["requested_book_id"],
                "label": "Requested Book",
                "owner_id": exchange["owner_id"]
            }
        ]

        if exchange["request_type"] == "Direct Swap":
            required_books.append({
                "book_id": exchange["offered_book_id"],
                "label": "Offered Book",
                "owner_id": exchange["requester_id"]
            })

        result = []

        for book in required_books:

            if not book["book_id"]:
                continue

            cursor.execute("""
                SELECT
                    photo_id,
                    photo_type,
                    uploaded_at
                FROM exchange_book_photos
                WHERE request_id = %s
                  AND book_id = %s
                  AND uploader_id = %s
                ORDER BY photo_id
            """, (
                request_id,
                book["book_id"],
                book["owner_id"]
            ))

            photos = cursor.fetchall()

            for photo in photos:

                if photo["uploaded_at"]:
                    photo["uploaded_at"] = (
                        photo["uploaded_at"].isoformat()
                    )

                photo["image_url"] = (
                    f"/api/exchange-photos/{photo['photo_id']}/image"
                )

            result.append({
                "book_id": book["book_id"],
                "book_label": book["label"],
                "can_upload": (
                    int(user_id) == int(book["owner_id"])
                    and exchange["exchange_status"] == "Accepted"
                ),
                "photos": photos,
                "uploaded_count": len(photos),
                "required_count": 4
            })

        return jsonify({
            "request_id": request_id,
            "books": result
        }), 200

    except Exception as error:

        print("Get exchange book photos error:", error)

        return jsonify({
            "error": "Unable to retrieve exchange photos."
        }), 500

    finally:

        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()

# =====================================================
# SECURE EXCHANGE PHOTO IMAGE ACCESS
# =====================================================

@app.route(
    "/api/exchange-photos/<int:photo_id>/image",
    methods=["GET"]
)
@login_required()
def view_exchange_photo(photo_id):

    user_id = session["user_id"]

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        # Only exchange participants can view the image
        cursor.execute("""
            SELECT
                ep.image_path
            FROM exchange_book_photos ep
            JOIN exchange_requests er
                ON ep.request_id = er.request_id
            JOIN books b
                ON er.requested_book_id = b.book_id
            WHERE ep.photo_id = %s
              AND er.status IN ('Accepted', 'Completed')
              AND (
                  er.requester_id = %s
                  OR b.user_id = %s
              )
        """, (photo_id, user_id, user_id))

        photo = cursor.fetchone()

        if not photo:
            return jsonify({
                "error": "Photo not found or access denied."
            }), 404

        filename = os.path.basename(photo["image_path"])

        return send_from_directory(
            EXCHANGE_PHOTO_FOLDER,
            filename
        )

    except Exception as error:

        print("View exchange photo error:", error)

        return jsonify({
            "error": "Unable to display exchange photo."
        }), 500

    finally:

        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()

# =====================================================
# PRIVATE EXCHANGE CHAT - SOCKET CONNECTION
# =====================================================

@socketio.on("connect")
def handle_chat_connect():

    # Only logged-in users can connect
    if not session.get("user_id"):
        return False


# =====================================================
# JOIN AN EXCHANGE CHAT ROOM
# =====================================================

@socketio.on("join_exchange_chat")
def handle_join_exchange_chat(data):

    user_id = session.get("user_id")

    if not user_id:
        emit("chat_error", {
            "error": "Please log in to access chat."
        })
        return

    request_id = (data or {}).get("request_id")

    if not request_id:
        emit("chat_error", {
            "error": "Exchange request ID is required."
        })
        return

    connection = None
    cursor = None

    try:
        request_id = int(request_id)

        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        # Verify that this user belongs to the exchange
        access = get_exchange_chat_access(
            cursor,
            request_id,
            user_id
        )

        if not access:
            emit("chat_error", {
                "error": "You are not authorized to access this chat."
            })
            return

        # Prevent joining when all required deliveries are confirmed
        if access["chat_locked"]:
            emit("chat_error", {
                "error": (
                    "This chat is locked. You can view previous "
                    "messages, but cannot join the conversation."
                )
            })
            return

        # Join the private room for this exchange
        room = f"exchange_{request_id}"
        join_room(room)

        emit("chat_joined", {
            "message": "You joined the exchange chat.",
            "request_id": request_id
        })

    except ValueError:

        emit("chat_error", {
            "error": "Invalid exchange request ID."
        })

    except Exception as error:

        print("Join exchange chat error:", error)

        emit("chat_error", {
            "error": "Unable to join the chat."
        })

    finally:

        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()

# =====================================================
# SEND AND SAVE EXCHANGE CHAT MESSAGE
# =====================================================

@socketio.on("send_exchange_message")
def handle_send_exchange_message(data):

    user_id = session.get("user_id")

    if not user_id:
        emit("chat_error", {
            "error": "Please log in to send messages."
        })
        return

    data = data or {}

    request_id = data.get("request_id")
    message_text = data.get("message_text")

    if not request_id or not message_text:
        emit("chat_error", {
            "error": "Exchange ID and message are required."
        })
        return

    message_text = str(message_text).strip()

    if not message_text:
        emit("chat_error", {
            "error": "Message cannot be empty."
        })
        return

    if len(message_text) > 2000:
        emit("chat_error", {
            "error": "Message cannot exceed 2000 characters."
        })
        return

    connection = None
    cursor = None

    try:
        request_id = int(request_id)

        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        # Verify exchange membership and access
        access = get_exchange_chat_access(
            cursor,
            request_id,
            user_id
        )

        if not access:
            emit("chat_error", {
                "error": "You are not authorized to send messages."
            })
            return

        # Prevent sending messages after chat is locked
        if access["chat_locked"]:
            emit("chat_error", {
                "error": (
                    "This chat is locked because all required "
                    "deliveries have been confirmed. You can still "
                    "view your previous messages."
                )
            })
            return

        # Save message in MySQL
        cursor.execute("""
            INSERT INTO exchange_messages (
                request_id,
                sender_id,
                message_text
            )
            VALUES (%s, %s, %s)
        """, (
            request_id,
            user_id,
            message_text
        ))

        message_id = cursor.lastrowid

        # Identify the other exchange participant
        recipient_id = (
            access["owner_id"]
            if user_id == access["requester_id"]
            else access["requester_id"]
        )

        # Create notification for the recipient
        create_notification(
            cursor,
            recipient_id,
            "You have received a new message in your book exchange!",
            "new_chat_message",
            request_id
        )

        # Prepare message details
        cursor.execute("""
            SELECT created_at
            FROM exchange_messages
            WHERE message_id = %s
        """, (message_id,))

        saved_message = cursor.fetchone()

        message = {
            "message_id": message_id,
            "request_id": request_id,
            "sender_id": user_id,
            "message_text": message_text,
            "created_at": (
                saved_message["created_at"].isoformat()
                if saved_message and saved_message["created_at"]
                else None
            )
        }

        # Save message and notification together
        connection.commit()

        # Send message to both exchange participants
        emit(
            "new_exchange_message",
            message,
            to=f"exchange_{request_id}"
        )

    except ValueError:

        emit("chat_error", {
            "error": "Invalid exchange request ID."
        })

    except Exception as error:

        if connection:
            connection.rollback()

        print("Send exchange message error:", error)

        emit("chat_error", {
            "error": "Unable to send your message."
        })

    finally:

        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()

# =====================================================
# GET PREVIOUS EXCHANGE CHAT MESSAGES
# =====================================================


@app.route(
    "/api/exchange-requests/<int:request_id>/messages",
    methods=["GET"]
)
@login_required()
def get_exchange_messages(request_id):

    user_id = session["user_id"]

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        # Verify that the user belongs to this exchange
        access = get_exchange_chat_access(
            cursor,
            request_id,
            user_id
        )

        if not access:
            return jsonify({
                "error": "You are not authorized to view this chat."
            }), 403

        # Retrieve previous messages with sender names
        cursor.execute("""
            SELECT
                em.message_id,
                em.request_id,
                em.sender_id,
                u.name AS sender_name,
                em.message_text,
                em.created_at
            FROM exchange_messages em
            JOIN users u
                ON em.sender_id = u.user_id
            WHERE em.request_id = %s
            ORDER BY em.created_at ASC, em.message_id ASC
        """, (request_id,))

        messages = cursor.fetchall()

        # Convert timestamps into JSON-compatible strings
        for message in messages:
            if message["created_at"]:
                message["created_at"] = (
                    message["created_at"].isoformat()
                )

        # Return chat history and lock status
        return jsonify({
            "request_id": request_id,
            "messages": messages,
            "chat_locked": bool(access["chat_locked"])
        }), 200

    except Exception as error:

        print("Get exchange messages error:", error)

        return jsonify({
            "error": "Unable to retrieve chat messages."
        }), 500

    finally:

        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()

# =====================================================
# HOME AND HEALTH APIs
# =====================================================

# Serve BookLoop main website
@app.route("/")
def home():
    return send_from_directory(os.path.dirname(app.root_path), "index.html")


# Serve main frontend CSS
@app.route("/styles.css")
def main_css():
    return send_from_directory(os.path.dirname(app.root_path), "styles.css")


# Serve main frontend JavaScript
@app.route("/app.js")
def main_js():
    return send_from_directory(os.path.dirname(app.root_path), "app.js")


@app.route("/api/health")
def health():
    return jsonify({
        "status": "healthy",
        "application": "BookLoop"
    })


# =====================================================
# USER REGISTRATION API
# =====================================================


@app.route("/api/register", methods=["POST"])
def register():

    data = request.get_json(silent=True) or {}

    name = (data.get("name") or "").strip()
    email = (data.get("email") or "").strip().lower()
    password = data.get("password") or ""
    phone = (data.get("phone") or "").strip()
    city = (data.get("city") or "").strip()

    if not name or not email or not password or not phone:
        return jsonify({
        "error": "Name, email, password and phone are required"
    }), 400

    if len(password) < 8:
        return jsonify({
            "error": "Password must contain at least 8 characters"
        }), 400

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor()

        # Check whether the email is already registered.
        cursor.execute(
            "SELECT user_id FROM users WHERE email = %s",
            (email,)
        )

        if cursor.fetchone():
            return jsonify({
                "error": "This email is already registered"
            }), 409

        # Generate email OTP.
        email_otp = generate_otp()
        email_otp_hash = hash_otp(email_otp)

        expires_at = datetime.now() + timedelta(minutes=5)

        # Remove any previous pending registration for this email.
        cursor.execute("""
            DELETE FROM pending_registrations
            WHERE email = %s
        """, (email,))

        # Store the new pending registration.
        cursor.execute("""
            INSERT INTO pending_registrations
            (
                name, email, password, phone, city,
                email_otp_hash, phone_otp_hash,
                email_verified, phone_verified,
                attempts, expires_at
            )
            VALUES (%s, %s, %s, %s, %s, %s, NULL, 0, 0, 0, %s)
        """, (
            name,
            email,
            generate_password_hash(password),
            phone,
            city,
            email_otp_hash,
            expires_at
        ))

        # Send the email OTP before committing the pending record.
        send_email_otp(email, email_otp)

        connection.commit()

        return jsonify({
            "message": "Email OTP sent successfully. Please verify your email.",
            "email": email
        }), 202

    except Exception as error:

        if connection:
            connection.rollback()

        print("Registration error:", error)

        return jsonify({
            "error": "Unable to start registration. Please try again."
        }), 500

    finally:

        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()



@app.route("/api/verify-email-otp", methods=["POST"])
def verify_email_otp():

    data = request.get_json(silent=True) or {}

    email = (data.get("email") or "").strip().lower()
    entered_otp = (data.get("otp") or "").strip()

    if not email or not entered_otp:
        return jsonify({
            "error": "Email and OTP are required"
        }), 400

    if not entered_otp.isdigit() or len(entered_otp) != 6:
        return jsonify({
            "error": "Please enter a valid 6-digit OTP"
        }), 400

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        cursor.execute("""
            SELECT *
            FROM pending_registrations
            WHERE email = %s
        """, (email,))

        pending = cursor.fetchone()

        if not pending:
            return jsonify({
                "error": "No pending registration found. Please register again."
            }), 404

        if datetime.now() > pending["expires_at"]:

            cursor.execute("""
                DELETE FROM pending_registrations
                WHERE pending_id = %s
            """, (pending["pending_id"],))

            connection.commit()

            return jsonify({
                "error": "OTP expired. Please register again."
            }), 400

        if pending["attempts"] >= 5:
            return jsonify({
                "error": "Too many incorrect attempts. Please register again."
            }), 429

        if not verify_otp(
            entered_otp,
            pending["email_otp_hash"]
        ):

            cursor.execute("""
                UPDATE pending_registrations
                SET attempts = attempts + 1
                WHERE pending_id = %s
            """, (pending["pending_id"],))

            connection.commit()

            return jsonify({
                "error": "Incorrect OTP. Please try again."
            }), 400

        # Create the verified user account.
        cursor.execute("""
            INSERT INTO users
            (
                name, email, password, phone, city,
                email_verified, phone_verified
            )
            VALUES (%s, %s, %s, %s, %s, 1, 0)
        """, (
            pending["name"],
            pending["email"],
            pending["password"],
            pending["phone"],
            pending["city"]
        ))

        user_id = cursor.lastrowid

        # Give the new user 10 welcome credits.
        cursor.execute("""
            INSERT INTO credits
            (user_id, balance, reserved_balance)
            VALUES (%s, %s, 0)
        """, (user_id, WELCOME_CREDITS))

        # Record the welcome credit transaction.
        cursor.execute("""
            INSERT INTO transactions
            (user_id, transaction_type, amount, description)
            VALUES (%s, 'Adjustment', %s, %s)
        """, (
            user_id,
            WELCOME_CREDITS,
            "Welcome bonus: 10 free BookLoop credits"
        ))

        # Remove the completed pending registration.
        cursor.execute("""
            DELETE FROM pending_registrations
            WHERE pending_id = %s
        """, (pending["pending_id"],))

        connection.commit()

        return jsonify({
            "message": "Email verified and registration completed successfully!",
            "user_id": user_id,
            "welcome_credits": WELCOME_CREDITS
        }), 201

    except mysql.connector.IntegrityError as error:

        if connection:
            connection.rollback()

        if error.errno == 1062:
            return jsonify({
                "error": "This email is already registered"
            }), 409

        print("Database error during verification:", error)

        return jsonify({
            "error": "Database constraint error"
        }), 400

    except Exception as error:

        if connection:
            connection.rollback()

        print("Email OTP verification error:", error)

        return jsonify({
            "error": "Unable to complete registration. Please try again."
        }), 500

    finally:

        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()

# =====================================================
# USER LOGIN API
# =====================================================



@app.route("/api/login", methods=["POST"])
def login():

    data = request.get_json(silent=True) or {}

    email = (data.get("email") or "").strip().lower()
    password = data.get("password")

    if not email or not password:
        return jsonify({
            "error": "Email and password are required"
        }), 400

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        cursor.execute("""
            SELECT user_id, name, email, password, city,
                   email_verified, role
            FROM users
            WHERE email = %s
        """, (email,))

        user = cursor.fetchone()

        if user is None or not check_password_hash(
            user["password"], password
        ):
            return jsonify({
                "error": "Invalid email or password"
            }), 401

        # Check email verification before login.
        if not user["email_verified"]:
            return jsonify({
                "error": "Please verify your email before logging in."
            }), 403

        # Create a fresh authenticated session.
        session.clear()
        session["user_id"] = user["user_id"]
        session["role"] = user["role"]
        session["csrf_token"] = secrets.token_urlsafe(32)
        session.permanent = True

        return jsonify({
            "message": "Login successful!",
            "csrf_token": session["csrf_token"],
            "role": user["role"],
            "user": {
                "user_id": user["user_id"],
                "name": user["name"],
                "email": user["email"],
                "city": user["city"],
                "role": user["role"]
            }
        }), 200

    except Exception as error:
        print("Login error:", error)

        return jsonify({
            "error": "Something went wrong during login"
        }), 500

    finally:
        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()

# =====================================================
# USER LOGOUT API
# =====================================================

@app.route("/api/logout", methods=["POST"])
def logout():

    if not session.get("user_id"):
        return jsonify({
            "error": "You are not logged in."
        }), 401

    csrf_token = request.headers.get("X-CSRF-Token")

    if not csrf_token or not secrets.compare_digest(
        csrf_token,
        session.get("csrf_token", "")
    ):
        return jsonify({
            "error": "Invalid CSRF token."
        }), 403

    session.clear()

    return jsonify({
        "message": "Logged out successfully."
    }), 200


@app.route("/api/session", methods=["GET"])
def get_session():

    user_id = session.get("user_id")

    if not user_id:
        return jsonify({"authenticated": False}), 200

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        cursor.execute("""
            SELECT user_id, name, email, city
            FROM users
            WHERE user_id = %s
        """, (user_id,))

        user = cursor.fetchone()

        if not user:
            session.clear()
            return jsonify({"authenticated": False}), 200

        return jsonify({
            "authenticated": True,
            "csrf_token": session.get("csrf_token"),
            "user": {
                "user_id": user["user_id"],
                "name": user["name"],
                "email": user["email"],
                "city": user["city"]
            }
        }), 200

    except Exception as error:
        print("Session check error:", error)
        return jsonify({
            "error": "Unable to verify session."
        }), 500

    finally:
        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()


# =====================================================
# PRIVATE USER DELIVERY ADDRESS APIs
# =====================================================

# SAVE A DELIVERY ADDRESS
@app.route("/api/addresses", methods=["POST"])
@login_required(require_csrf=True)
def save_delivery_address():

    user_id = session["user_id"]
    data = request.get_json(silent=True) or {}

    full_name = (data.get("full_name") or "").strip()
    phone = (data.get("phone") or "").strip()
    address_line1 = (data.get("address_line1") or "").strip()
    address_line2 = (data.get("address_line2") or "").strip()
    city = (data.get("city") or "").strip()
    state = (data.get("state") or "").strip()
    postal_code = (data.get("postal_code") or "").strip()
    landmark = (data.get("landmark") or "").strip()
    is_default = data.get("is_default", False)

    # Validate required fields and lengths.
    if not all([
        full_name, phone, address_line1,
        city, state, postal_code
    ]):
        return jsonify({
            "error": "Please fill in all required address fields."
        }), 400

    if (
        len(full_name) > 100
        or len(phone) > 15
        or len(address_line1) > 255
        or len(address_line2) > 255
        or len(city) > 100
        or len(state) > 100
        or len(postal_code) > 10
        or len(landmark) > 255
    ):
        return jsonify({
            "error": "One or more address fields exceed the allowed length."
        }), 400

    # Accept phone numbers containing digits, spaces,
    # hyphens, parentheses, and an optional leading +.
    phone_digits = "".join(
        character for character in phone if character.isdigit()
    )

    if (
        len(phone_digits) < 7
        or len(phone_digits) > 15
        or any(
            not (character.isdigit() or character in " +-()")
            for character in phone
        )
        or phone.count("+") > 1
        or ("+" in phone and not phone.startswith("+"))
    ):
        return jsonify({
            "error": "Please enter a valid phone number."
        }), 400

    if not isinstance(is_default, bool):
        return jsonify({
            "error": "Invalid default address selection."
        }), 400

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor()

        # Check whether this is the user's first saved address.
        cursor.execute("""
            SELECT COUNT(*)
            FROM user_addresses
            WHERE user_id = %s
        """, (user_id,))

        address_count = cursor.fetchone()[0]

        # The first saved address becomes the default automatically.
        if address_count == 0:
            is_default = True

        # Only one address should be marked as default.
        if is_default:
            cursor.execute("""
                UPDATE user_addresses
                SET is_default = FALSE
                WHERE user_id = %s
            """, (user_id,))

        cursor.execute("""
            INSERT INTO user_addresses (
                user_id,
                full_name,
                phone,
                address_line1,
                address_line2,
                city,
                state,
                postal_code,
                landmark,
                is_default
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
        """, (
            user_id,
            full_name,
            phone,
            address_line1,
            address_line2 or None,
            city,
            state,
            postal_code,
            landmark or None,
            is_default
        ))

        address_id = cursor.lastrowid
        connection.commit()

        return jsonify({
            "message": "Delivery address saved successfully!",
            "address_id": address_id
        }), 201

    except Exception as error:
        if connection:
            connection.rollback()

        print("Save address error:", error)

        return jsonify({
            "error": "Could not save delivery address."
        }), 500

    finally:
        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()

# =====================================================
# UPDATE SAVED DELIVERY ADDRESS
# =====================================================

@app.route("/api/addresses/<int:address_id>", methods=["PUT"])
@login_required(require_csrf=True)
def update_delivery_address(address_id):

    user_id = session["user_id"]
    data = request.get_json(silent=True) or {}

    full_name = (data.get("full_name") or "").strip()
    phone = (data.get("phone") or "").strip()
    address_line1 = (data.get("address_line1") or "").strip()
    address_line2 = (data.get("address_line2") or "").strip()
    city = (data.get("city") or "").strip()
    state = (data.get("state") or "").strip()
    postal_code = (data.get("postal_code") or "").strip()
    landmark = (data.get("landmark") or "").strip()
    is_default = data.get("is_default", False)

    # Validate required fields
    if not all([
        full_name, phone, address_line1,
        city, state, postal_code
    ]):
        return jsonify({
            "error": "Please fill in all required address fields."
        }), 400

    # Validate field lengths
    if (
        len(full_name) > 100
        or len(phone) > 15
        or len(address_line1) > 255
        or len(address_line2) > 255
        or len(city) > 100
        or len(state) > 100
        or len(postal_code) > 10
        or len(landmark) > 255
    ):
        return jsonify({
            "error": "One or more address fields exceed the allowed length."
        }), 400

    # Validate phone number
    phone_digits = "".join(
        character for character in phone if character.isdigit()
    )

    if (
        len(phone_digits) < 7
        or len(phone_digits) > 15
        or any(
            not (character.isdigit() or character in " +-()")
            for character in phone
        )
        or phone.count("+") > 1
        or ("+" in phone and not phone.startswith("+"))
    ):
        return jsonify({
            "error": "Please enter a valid phone number."
        }), 400

    if not isinstance(is_default, bool):
        return jsonify({
            "error": "Invalid default address selection."
        }), 400

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor()

        # Verify that this address belongs to the logged-in user.
        cursor.execute("""
            SELECT is_default
            FROM user_addresses
            WHERE address_id = %s AND user_id = %s
            FOR UPDATE
        """, (address_id, user_id))

        existing_address = cursor.fetchone()

        if not existing_address:
            connection.rollback()
            return jsonify({
                "error": "Address not found."
            }), 404

        was_default = bool(existing_address[0])

        # Keep the existing default unless another address is selected.
        final_default = is_default or was_default

        if final_default:
            cursor.execute("""
                UPDATE user_addresses
                SET is_default = FALSE
                WHERE user_id = %s
            """, (user_id,))

        cursor.execute("""
            UPDATE user_addresses
            SET
                full_name = %s,
                phone = %s,
                address_line1 = %s,
                address_line2 = %s,
                city = %s,
                state = %s,
                postal_code = %s,
                landmark = %s,
                is_default = %s
            WHERE address_id = %s
              AND user_id = %s
        """, (
            full_name,
            phone,
            address_line1,
            address_line2 or None,
            city,
            state,
            postal_code,
            landmark or None,
            final_default,
            address_id,
            user_id
        ))

        connection.commit()

        return jsonify({
            "message": "Delivery address updated successfully!"
        }), 200

    except Exception as error:
        if connection:
            connection.rollback()

        print("Update address error:", error)

        return jsonify({
            "error": "Could not update delivery address."
        }), 500

    finally:
        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()

# GET THE LOGGED-IN USER'S SAVED ADDRESSES
@app.route("/api/addresses", methods=["GET"])
@login_required()
def get_delivery_addresses():

    user_id = session["user_id"]

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        cursor.execute("""
            SELECT
                address_id,
                full_name,
                phone,
                address_line1,
                address_line2,
                city,
                state,
                postal_code,
                landmark,
                is_default,
                created_at
            FROM user_addresses
            WHERE user_id = %s
            ORDER BY is_default DESC, created_at DESC
        """, (user_id,))

        addresses = cursor.fetchall()

        return jsonify({
            "addresses": addresses
        }), 200

    except Exception as error:
        print("Get addresses error:", error)

        return jsonify({
            "error": "Could not retrieve delivery addresses."
        }), 500

    finally:
        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()


# DELETE A SAVED DELIVERY ADDRESS
@app.route("/api/addresses/<int:address_id>", methods=["DELETE"])
@login_required(require_csrf=True)
def delete_delivery_address(address_id):

    user_id = session["user_id"]

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)
        connection.start_transaction()

        # Find the address only if it belongs to this user.
        cursor.execute("""
            SELECT address_id, is_default
            FROM user_addresses
            WHERE address_id = %s
              AND user_id = %s
            FOR UPDATE
        """, (address_id, user_id))

        address = cursor.fetchone()

        if not address:
            connection.rollback()
            return jsonify({
                "error": "Address not found or access denied."
            }), 404

        cursor.execute("""
            DELETE FROM user_addresses
            WHERE address_id = %s
              AND user_id = %s
        """, (address_id, user_id))

        # If the default address was deleted, promote another address.
        if address["is_default"]:
            cursor.execute("""
                SELECT address_id
                FROM user_addresses
                WHERE user_id = %s
                ORDER BY created_at DESC
                LIMIT 1
            """, (user_id,))

            next_address = cursor.fetchone()

            if next_address:
                cursor.execute("""
                    UPDATE user_addresses
                    SET is_default = TRUE
                    WHERE address_id = %s
                      AND user_id = %s
                """, (next_address["address_id"], user_id))

        connection.commit()

        return jsonify({
            "message": "Delivery address deleted successfully."
        }), 200

    except Exception as error:
        if connection:
            connection.rollback()

        print("Delete address error:", error)

        return jsonify({
            "error": "Could not delete delivery address."
        }), 500

    finally:
        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()

# =====================================================
# CREDIT BALANCE AND TRANSACTION HISTORY
# =====================================================

@app.route("/api/credits/<int:user_id>", methods=["GET"])
@login_required()
def get_credits(user_id):

    if user_id != session["user_id"]:
        return jsonify({
            "error": "You are not authorized to view these credits."
        }), 403

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        cursor.execute("""
            SELECT balance, reserved_balance
            FROM credits
            WHERE user_id = %s
        """, (session["user_id"],))

        account = cursor.fetchone()

        if not account:
            return jsonify({
                "error": "Credit account not found"
            }), 404

        cursor.execute("""
            SELECT
                transaction_id,
                request_id,
                transaction_type,
                amount,
                description,
                created_at
            FROM transactions
            WHERE user_id = %s
            ORDER BY created_at DESC, transaction_id DESC
        """, (session["user_id"],))

        transactions = cursor.fetchall()

        available = (
            account["balance"] - account["reserved_balance"]
        )

        return jsonify({
            "balance": account["balance"],
            "reserved_balance": account["reserved_balance"],
            "available_balance": available,
            "transactions": transactions
        }), 200

    except Exception as error:
        print("Get credits error:", error)

        return jsonify({
            "error": "Could not retrieve credit information"
        }), 500

    finally:
        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()

# =====================================================
# ADD BOOK API
# =====================================================

@app.route("/api/books", methods=["POST"])
@login_required(require_csrf=True)
def add_book():

    # Get the authenticated user's ID from the session
    user_id = session["user_id"]

    title = request.form.get("title")
    author = request.form.get("author")
    isbn = request.form.get("isbn")
    category = request.form.get("category")
    book_condition = request.form.get("book_condition", "Good")
    description = request.form.get("description")

    photo = request.files.get("book_image")

    if not title:
        return jsonify({
            "error": "Book title is required"
        }), 400

    if not photo or not photo.filename:
        return jsonify({
            "error": "Please take and upload a book photo"
        }), 400

    if book_condition not in ["New", "Good", "Fair"]:
        return jsonify({
            "error": "Condition must be New, Good or Fair"
        }), 400

    allowed_extensions = {".jpg", ".jpeg", ".png", ".webp"}
    extension = os.path.splitext(
        secure_filename(photo.filename)
    )[1].lower()

    if extension not in allowed_extensions:
        return jsonify({
            "error": "Only JPG, JPEG, PNG and WEBP photos are allowed"
        }), 400

    # Generate a unique filename
    filename = f"{uuid.uuid4().hex}{extension}"
    image_path = f"/uploads/{filename}"
    saved_file = os.path.join(
        app.config["UPLOAD_FOLDER"],
        filename
    )

    connection = None
    cursor = None

    try:
        # Save the uploaded photo
        photo.save(saved_file)

        connection = get_db_connection()
        cursor = connection.cursor()

        cursor.execute("""
            INSERT INTO books
            (user_id, title, author, isbn, category,
             book_condition, description, image_path)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
        """, (
            user_id, title, author, isbn, category,
            book_condition, description, image_path
        ))

        book_id = cursor.lastrowid
        connection.commit()

        return jsonify({
            "message": "Book added successfully!",
            "book_id": book_id,
            "title": title,
            "image_path": image_path
        }), 201

    except Exception as error:
        if connection:
            connection.rollback()

        # Remove the photo if the database operation fails
        if os.path.exists(saved_file):
            os.remove(saved_file)

        print("Add book error:", error)

        return jsonify({
            "error": "Could not add book"
        }), 500

    finally:
        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()

@app.route("/uploads/<path:filename>")
def uploaded_book_image(filename):
    return send_from_directory(app.config["UPLOAD_FOLDER"], filename)


# =====================================================
# GET AVAILABLE BOOKS API
# =====================================================

@app.route("/api/books", methods=["GET"])
def get_books():

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        cursor.execute("""
            SELECT
                books.book_id,
                books.user_id,
                books.title,
                books.author,
                books.isbn,
                books.category,
                books.book_condition,
                books.description,
                books.image_path,
                books.status,
                users.name AS owner_name,
                users.city AS owner_city,

                EXISTS (
                    SELECT 1
                    FROM exchange_requests er
                    WHERE er.requested_book_id = books.book_id
                      AND er.status = 'Pending'
                ) AS has_pending_request

            FROM books
            JOIN users ON books.user_id = users.user_id
            WHERE books.status != 'Removed'
            ORDER BY books.created_at DESC
        """)

        books = cursor.fetchall()

        return jsonify({
            "total_books": len(books),
            "books": books
        }), 200

    except Exception as error:
        print("Get books error:", error)

        return jsonify({
            "error": "Could not retrieve books"
        }), 500

    finally:
        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()

# =====================================================
# UPDATE BOOK API
# =====================================================


@app.route("/api/books/<int:book_id>", methods=["PUT"])
@login_required(require_csrf=True)
def update_book(book_id):

    # Identify the authenticated user
    user_id = session["user_id"]

    data = request.get_json(silent=True) or {}

    title = (data.get("title") or "").strip()
    author = data.get("author")
    category = data.get("category")
    book_condition = data.get("book_condition")
    description = data.get("description")

    if not title or len(title) > 255:
        return jsonify({
        "error": "Book title is required and must not exceed 255 characters."
    }), 400
        
    if book_condition and book_condition not in ["New", "Good", "Fair"]:
        return jsonify({
            "error": "Condition must be New, Good or Fair"
        }), 400

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor()

        # Update only if the logged-in user owns this book
        cursor.execute("""
            UPDATE books
            SET title = %s,
                author = %s,
                category = %s,
                book_condition = %s,
                description = %s
            WHERE book_id = %s
              AND user_id = %s
              AND status = 'Available'
        """, (
            title, author, category,
            book_condition or "Good",
            description,
            book_id,
            user_id
        ))

        if cursor.rowcount == 0:
            connection.rollback()
            return jsonify({
                "error": "Book not found, unavailable, or you are not authorized to edit it."
            }), 404

        connection.commit()

        return jsonify({
            "message": "Book updated successfully!",
            "book_id": book_id
        }), 200

    except Exception as error:
        if connection:
            connection.rollback()

        print("Update book error:", error)

        return jsonify({
            "error": "Could not update book"
        }), 500

    finally:
        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()

# =====================================================
# DELETE BOOK API (SOFT DELETE)
# =====================================================


@app.route("/api/books/<int:book_id>", methods=["DELETE"])
@login_required(require_csrf=True)
def delete_book(book_id):

    # Identify the logged-in user
    user_id = session["user_id"]

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor()

        # Only the owner can remove their own available book
        cursor.execute("""
            UPDATE books
            SET status = 'Removed'
            WHERE book_id = %s
              AND user_id = %s
              AND status = 'Available'
        """, (book_id, user_id))

        if cursor.rowcount == 0:
            connection.rollback()
            return jsonify({
                "error": "Book not found, already removed, or you are not authorized to remove it."
            }), 404

        connection.commit()

        return jsonify({
            "message": "Book removed successfully!",
            "book_id": book_id
        }), 200

    except Exception as error:
        if connection:
            connection.rollback()

        print("Delete book error:", error)

        return jsonify({
            "error": "Could not remove book"
        }), 500

    finally:
        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()


# =====================================================
# SEARCH BOOKS API
# =====================================================

@app.route("/api/books/search", methods=["GET"])
def search_books():

    keyword = request.args.get("q", "").strip()
    city = request.args.get("city", "").strip()
    category = request.args.get("category", "").strip()

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        query = """
            SELECT
                books.book_id,
                books.title,
                books.author,
                books.category,
                books.book_condition,
                books.description,
                users.name AS owner_name,
                users.city AS owner_city
            FROM books
            JOIN users ON books.user_id = users.user_id

        """

        values = []

        if keyword:
            query += """
                AND (
                    books.title LIKE %s
                    OR books.author LIKE %s
                    OR books.category LIKE %s
                )
            """
            search_value = f"%{keyword}%"
            values.extend([search_value] * 3)

        if city:
            query += " AND users.city LIKE %s"
            values.append(f"%{city}%")

        if category:
            query += " AND books.category LIKE %s"
            values.append(f"%{category}%")

        query += " ORDER BY books.created_at DESC"

        cursor.execute(query, tuple(values))
        results = cursor.fetchall()

        return jsonify({
            "total_results": len(results),
            "books": results
        }), 200

    except Exception as error:
        print("Search books error:", error)

        return jsonify({
            "error": "Could not search books"
        }), 500

    finally:
        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()


# ==================================================
# NOTIFICATION HELPER
# ==================================================

def create_notification(cursor, user_id, message,
                        notification_type, request_id=None):

    cursor.execute("""
        INSERT INTO notifications
        (user_id, message, notification_type, related_request_id)
        VALUES (%s, %s, %s, %s)
    """, (
        user_id,
        message,
        notification_type,
        request_id
    ))


# =====================================================
#  GET EXCHANGE REQUESTS
# =====================================================
@app.route("/api/exchange-requests", methods=["GET"])
@login_required()
def get_exchange_requests():

    # Always use the authenticated user's ID
    user_id = session["user_id"]

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        cursor.execute("""
            SELECT
                er.request_id,
                er.requester_id,
                er.requested_book_id,
                er.offered_book_id,
                er.request_type,
                er.status,
                er.message,
                er.rejection_reason,
                er.requester_confirmed,
                er.owner_confirmed,
                er.created_at,

                EXISTS (
                    SELECT 1
                    FROM reviews r
                    WHERE r.request_id = er.request_id
                    AND r.reviewer_id = %s
                ) AS review_submitted,

                requested.title AS requested_book_title,
                offered.title AS offered_book_title,
                owner.name AS owner_name
            FROM exchange_requests er
            JOIN books requested
                ON er.requested_book_id = requested.book_id
            JOIN users owner
                ON requested.user_id = owner.user_id
            LEFT JOIN books offered
                ON er.offered_book_id = offered.book_id
            WHERE er.requester_id = %s
            ORDER BY er.created_at DESC
        """, (user_id, user_id))

        sent_requests = cursor.fetchall()
        for row in sent_requests:
            if row.get("created_at"):
                row["created_at"] = row["created_at"].strftime(
                    "%Y-%m-%dT%H:%M:%S+05:30"
                )

        cursor.execute("""
            SELECT
                er.request_id,
                er.requester_id,
                er.requested_book_id,
                er.offered_book_id,
                er.request_type,
                er.status,
                er.message,
                er.rejection_reason,
                er.requester_confirmed,
                er.owner_confirmed,
                er.created_at,

                EXISTS (
                    SELECT 1
                    FROM reviews r
                    WHERE r.request_id = er.request_id
                    AND r.reviewer_id = %s
                ) AS review_submitted,

                requested.title AS requested_book_title,
                offered.title AS offered_book_title,
                requester.name AS requester_name
            FROM exchange_requests er
            JOIN books requested
                ON er.requested_book_id = requested.book_id
            JOIN users requester
                ON er.requester_id = requester.user_id
            LEFT JOIN books offered
                ON er.offered_book_id = offered.book_id
            WHERE requested.user_id = %s
            ORDER BY er.created_at DESC
        """, (user_id, user_id))

        received_requests = cursor.fetchall()
        for row in received_requests:
            if row.get("created_at"):
                row["created_at"] = row["created_at"].strftime(
                    "%Y-%m-%dT%H:%M:%S+05:30"
                )

        return jsonify({
            "sent_requests": sent_requests,
            "received_requests": received_requests
        }), 200

    except Exception as error:
        print("Get exchange requests error:", error)

        return jsonify({
            "error": "Could not retrieve exchange requests"
        }), 500

    finally:
        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()


# =====================================================
# CREATE EXCHANGE REQUEST
# =====================================================


@app.route("/api/exchange-requests", methods=["POST"])
@login_required(require_csrf=True)
def create_exchange_request():

    data = request.get_json(silent=True) or {}

    requester_id = session["user_id"]
    requested_book_id = data.get("requested_book_id")
    offered_book_id = data.get("offered_book_id")
    request_type = data.get("request_type")
    message = (data.get("message") or "").strip()

    if not requested_book_id:
        return jsonify({
        "error": "Requested book ID is required"
    }), 400

    if request_type not in ["Direct Swap", "Credit Exchange"]:
        return jsonify({
            "error": "Invalid exchange request type"
        }), 400

    try:
        requester_id = int(requester_id)
        requested_book_id = int(requested_book_id)

        if request_type == "Direct Swap":
            if not offered_book_id:
                return jsonify({
                    "error": "Please select a book to offer"
                }), 400

            offered_book_id = int(offered_book_id)

        else:
            offered_book_id = None

        if requester_id <= 0 or requested_book_id <= 0:
            raise ValueError()

        if offered_book_id is not None and offered_book_id <= 0:
            raise ValueError()

    except (ValueError, TypeError):
        return jsonify({
            "error": "Invalid user or book ID"
        }), 400

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)
        connection.start_transaction()

        # Check the requested book.
        cursor.execute("""
            SELECT book_id, user_id, title, status
            FROM books
            WHERE book_id = %s
            FOR UPDATE
        """, (requested_book_id,))

        requested_book = cursor.fetchone()

        if not requested_book:
            connection.rollback()
            return jsonify({
                "error": "Book not found"
            }), 404

        if requested_book["user_id"] == requester_id:
            connection.rollback()
            return jsonify({
                "error": "You cannot request your own book"
            }), 400

        if requested_book["status"] != "Available":
            connection.rollback()
            return jsonify({
                "error": "This book is no longer available"
            }), 400

        # Check whether the requested book is already involved
        # in another active exchange, either as requested or offered.
        cursor.execute("""
            SELECT request_id
            FROM exchange_requests
            WHERE (
                requested_book_id = %s
                OR offered_book_id = %s
            )
            AND status IN ('Pending', 'Accepted')
            LIMIT 1
            FOR UPDATE
        """, (requested_book_id, requested_book_id))

        existing_request = cursor.fetchone()

        if existing_request:
            connection.rollback()
            return jsonify({
                "error": "This book already has a pending exchange request"
            }), 409

        # Validate the offered book for Direct Swap.
        if request_type == "Direct Swap":

            if offered_book_id == requested_book_id:
                connection.rollback()
                return jsonify({
                    "error": "You cannot offer the same book"
                }), 400

            cursor.execute("""
                SELECT book_id, user_id, status
                FROM books
                WHERE book_id = %s
                FOR UPDATE
            """, (offered_book_id,))

            offered_book = cursor.fetchone()

            if (
                not offered_book
                or offered_book["user_id"] != requester_id
                or offered_book["status"] != "Available"
            ):
                connection.rollback()
                return jsonify({
                    "error": "Your offered book is unavailable"
                }), 400

            # Check whether the offered book is already involved
            # in another active exchange request.
            cursor.execute("""
                SELECT request_id
                FROM exchange_requests
                WHERE (
                    requested_book_id = %s
                    OR offered_book_id = %s
                )
                AND status IN ('Pending', 'Accepted')
                LIMIT 1
                FOR UPDATE
            """, (offered_book_id, offered_book_id))

            existing_offer_request = cursor.fetchone()

            if existing_offer_request:
                connection.rollback()
                return jsonify({
                    "error": "This book is already involved in another active exchange"
                }), 409

        # Reserve credits for Credit Exchange.
        if request_type == "Credit Exchange":

            ensure_credit_account(cursor, requester_id)

            cursor.execute("""
                SELECT balance, reserved_balance
                FROM credits
                WHERE user_id = %s
                FOR UPDATE
            """, (requester_id,))

            credit_account = cursor.fetchone()

            available_credits = (
                credit_account["balance"]
                - credit_account["reserved_balance"]
            )

            if available_credits < CREDIT_COST:
                connection.rollback()
                return jsonify({
                    "error": "Insufficient available credits"
                }), 400

            cursor.execute("""
                UPDATE credits
                SET reserved_balance = reserved_balance + %s
                WHERE user_id = %s
            """, (CREDIT_COST, requester_id))

        # Create the exchange request.
        cursor.execute("""
            INSERT INTO exchange_requests (
                requester_id,
                requested_book_id,
                offered_book_id,
                request_type,
                status,
                message,
                requester_confirmed,
                owner_confirmed
            )
            VALUES (%s, %s, %s, %s, 'Pending', %s, 0, 0)
        """, (
            requester_id,
            requested_book_id,
            offered_book_id,
            request_type,
            message
        ))

        request_id = cursor.lastrowid

        # Notify the book owner.
        create_notification(
            cursor,
            requested_book["user_id"],
            f"New exchange request received for '{requested_book['title']}'.",
            "exchange_request",
            request_id
        )

        connection.commit()

        return jsonify({
            "message": "Exchange request sent successfully!",
            "request_id": request_id,
            "status": "Pending"
        }), 201

    except Exception as error:
        if connection:
            connection.rollback()

        print("Create exchange request error:", error)

        return jsonify({
            "error": "Could not create exchange request"
        }), 500

    finally:
        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()


# =====================================================
# ACCEPT, REJECT OR CANCEL AN EXCHANGE REQUEST
# =====================================================

@app.route("/api/exchange-requests/<int:request_id>", methods=["PATCH"])
@login_required(require_csrf=True)
def update_exchange_request(request_id):

    data = request.get_json(silent=True) or {}

    user_id = session["user_id"]
    action = data.get("action")
    rejection_reason = (data.get("rejection_reason") or "").strip()

    if action not in ["accept", "reject", "cancel"]:
        return jsonify({
        "error": "A valid action is required"
    }), 400

    if action == "reject" and not rejection_reason:
        return jsonify({
            "error": "Please provide a reason for rejecting the request."
        }), 400

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)
        connection.start_transaction()

        cursor.execute("""
            SELECT
                er.request_id,
                er.requester_id,
                er.requested_book_id,
                er.offered_book_id,
                er.request_type,
                er.status,
                er.requester_confirmed,
                er.owner_confirmed,
                b.user_id AS owner_id,
                b.status AS book_status
            FROM exchange_requests er
            JOIN books b
                ON er.requested_book_id = b.book_id
            WHERE er.request_id = %s
            FOR UPDATE
        """, (request_id,))

        exchange_request = cursor.fetchone()

        if not exchange_request:
            connection.rollback()
            return jsonify({
                "error": "Exchange request not found"
            }), 404

        current_status = exchange_request["status"]

        # ACCEPT OR REJECT: Only owner can process pending requests.
        if action in ["accept", "reject"]:

            if current_status != "Pending":
                connection.rollback()
                return jsonify({
                    "error": "This request has already been processed"
                }), 400

            if exchange_request["owner_id"] != user_id:
                connection.rollback()
                return jsonify({
                    "error": "Only the book owner can process this request"
                }), 403

        # CANCEL: Different rules for Pending and Accepted requests.
        if action == "cancel":

            if current_status == "Pending":

                if exchange_request["requester_id"] != user_id:
                    connection.rollback()
                    return jsonify({
                        "error": "Only the requester can cancel a pending request"
                    }), 403

            elif current_status == "Accepted":

                if exchange_request["owner_id"] != user_id:
                    connection.rollback()
                    return jsonify({
                        "error": "Only the book owner can cancel an accepted exchange"
                    }), 403

                if (
                    exchange_request["requester_confirmed"]
                    or exchange_request["owner_confirmed"]
                ):
                    connection.rollback()
                    return jsonify({
                        "error": "This exchange cannot be cancelled after a user has confirmed it."
                    }), 400

            else:
                connection.rollback()
                return jsonify({
                    "error": "This request cannot be cancelled"
                }), 400

        # ---------------------------------------
        # ACCEPT
        # ---------------------------------------
        if action == "accept":

            if exchange_request["book_status"] != "Available":
                connection.rollback()
                return jsonify({
                    "error": "This book is no longer available"
                }), 400

            # Direct Swap: Reserve the requester's offered book too.
            if exchange_request["request_type"] == "Direct Swap":

                cursor.execute("""
                    SELECT user_id, status
                    FROM books
                    WHERE book_id = %s
                    FOR UPDATE
                """, (exchange_request["offered_book_id"],))

                offered_book = cursor.fetchone()

                if (
                    not offered_book
                    or offered_book["user_id"] != exchange_request["requester_id"]
                    or offered_book["status"] != "Available"
                ):
                    connection.rollback()
                    return jsonify({
                        "error": "The offered book is no longer available"
                    }), 400

                cursor.execute("""
                    UPDATE books
                    SET status = 'Reserved'
                    WHERE book_id = %s
                      AND status = 'Available'
                """, (exchange_request["offered_book_id"],))

                if cursor.rowcount != 1:
                    connection.rollback()
                    return jsonify({
                        "error": "The offered book has already been reserved"
                    }), 409

            cursor.execute("""
                UPDATE books
                SET status = 'Reserved'
                WHERE book_id = %s
                  AND status = 'Available'
            """, (exchange_request["requested_book_id"],))

            if cursor.rowcount != 1:
                connection.rollback()
                return jsonify({
                    "error": "This book has already been reserved"
                }), 409

            cursor.execute("""
                UPDATE exchange_requests
                SET status = 'Accepted'
                WHERE request_id = %s
                  AND status = 'Pending'
            """, (request_id,))

            # Reject other pending requests for this book.
            cursor.execute("""
                SELECT request_id, requester_id, request_type
                FROM exchange_requests
                WHERE requested_book_id = %s
                  AND request_id != %s
                  AND status = 'Pending'
                FOR UPDATE
            """, (
                exchange_request["requested_book_id"],
                request_id
            ))

            other_requests = cursor.fetchall()

            for other in other_requests:

                release_credit_hold(
                    cursor,
                    other["requester_id"],
                    other["request_type"]
                )

                cursor.execute("""
                    UPDATE exchange_requests
                    SET status = 'Rejected',
                        rejection_reason = %s
                    WHERE request_id = %s
                """, (
                    "This book has been reserved for another exchange request.",
                    other["request_id"]
                ))

        # ---------------------------------------
        # REJECT
        # ---------------------------------------
        elif action == "reject":

            release_credit_hold(
                cursor,
                exchange_request["requester_id"],
                exchange_request["request_type"]
            )

            cursor.execute("""
                UPDATE exchange_requests
                SET status = 'Rejected',
                    rejection_reason = %s
                WHERE request_id = %s
            """, (rejection_reason, request_id))

        # ---------------------------------------
        # CANCEL
        # ---------------------------------------
        elif action == "cancel":

            # Release reserved credits for Credit Exchange.
            release_credit_hold(
                cursor,
                exchange_request["requester_id"],
                exchange_request["request_type"]
            )

            # If exchange was accepted, release reserved books.
            if current_status == "Accepted":

                cursor.execute("""
                    UPDATE books
                    SET status = 'Available'
                    WHERE book_id = %s
                      AND status = 'Reserved'
                """, (exchange_request["requested_book_id"],))

                # Direct Swap has two reserved books.
                if (
                    exchange_request["request_type"] == "Direct Swap"
                    and exchange_request["offered_book_id"]
                ):
                    cursor.execute("""
                        UPDATE books
                        SET status = 'Available'
                        WHERE book_id = %s
                          AND status = 'Reserved'
                    """, (exchange_request["offered_book_id"],))

            cursor.execute("""
                UPDATE exchange_requests
                SET status = 'Cancelled'
                WHERE request_id = %s
            """, (request_id,))

        # ---------------------------------------
        # CREATE EXCHANGE ACTION NOTIFICATIONS
        # ---------------------------------------

        if action == "accept":

            create_notification(
                cursor,
                exchange_request["requester_id"],
                "Your exchange request has been accepted!",
                "exchange_accepted",
                request_id
            )

        elif action == "reject":

            create_notification(
                cursor,
                exchange_request["requester_id"],
                f"Your exchange request was rejected. Reason: {rejection_reason}",
                "exchange_rejected",
                request_id
            )

        elif action == "cancel":

            # Notify the other participant.
            recipient_id = (
                exchange_request["owner_id"]
                if user_id == exchange_request["requester_id"]
                else exchange_request["requester_id"]
            )

            create_notification(
                cursor,
                recipient_id,
                "An exchange request has been cancelled.",
                "exchange_cancelled",
                request_id
            )

        connection.commit()

        return jsonify({
            "message": {
                "accept": "Exchange request accepted successfully!",
                "reject": "Exchange request rejected successfully!",
                "cancel": "Exchange request cancelled successfully!"
            }[action],
            "request_id": request_id,
            "status": {
                "accept": "Accepted",
                "reject": "Rejected",
                "cancel": "Cancelled"
            }[action],
            "rejection_reason": (
                rejection_reason if action == "reject" else None
            )
        }), 200

    except Exception as error:
        if connection:
            connection.rollback()

        print("Update exchange request error:", error)

        return jsonify({
            "error": "Could not update exchange request"
        }), 500

    finally:
        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()


# =====================================================
# SELECT DELIVERY ADDRESS AND PREPARE SHIPMENTS
# =====================================================


@app.route(
    "/api/exchange-requests/<int:request_id>/deliveries/prepare",
    methods=["POST"]
)
@login_required(require_csrf=True)
def prepare_exchange_deliveries(request_id):

    data = request.get_json(silent=True) or {}
    user_id = session["user_id"]

    try:
        address_id = int(data.get("address_id"))
        if address_id <= 0:
            raise ValueError
    except (TypeError, ValueError):
        return jsonify({
            "error": "A valid address ID is required"
        }), 400

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)
        connection.start_transaction()

        # ---------------------------------------
        # GET EXCHANGE AND VERIFY PARTICIPANTS
        # ---------------------------------------

        cursor.execute("""
            SELECT
                er.request_id,
                er.requester_id,
                er.request_type,
                er.status,
                b.user_id AS owner_id
            FROM exchange_requests er
            JOIN books b
                ON er.requested_book_id = b.book_id
            WHERE er.request_id = %s
            FOR UPDATE
        """, (request_id,))

        exchange = cursor.fetchone()

        if not exchange:
            connection.rollback()
            return jsonify({
                "error": "Exchange request not found"
            }), 404

        if exchange["status"] != "Accepted":
            connection.rollback()
            return jsonify({
                "error": "Addresses can only be selected for accepted exchanges"
            }), 400

        requester_id = exchange["requester_id"]
        owner_id = exchange["owner_id"]

        if user_id not in [requester_id, owner_id]:
            connection.rollback()
            return jsonify({
                "error": "You are not a participant in this exchange"
            }), 403

        if requester_id == owner_id:
            connection.rollback()
            return jsonify({
                "error": "Invalid exchange participants"
            }), 400

        # ---------------------------------------
        # PREVENT DUPLICATE DELIVERY RECORDS
        # ---------------------------------------

        cursor.execute("""
            SELECT delivery_id
            FROM exchange_deliveries
            WHERE request_id = %s
        """, (request_id,))

        existing_deliveries = cursor.fetchall()

        if existing_deliveries:
            connection.rollback()
            return jsonify({
                "message": "Delivery records have already been created",
                "deliveries_created": len(existing_deliveries)
            }), 200

        # ---------------------------------------
        # VERIFY SELECTED ADDRESS
        # ---------------------------------------

        cursor.execute("""
            SELECT *
            FROM user_addresses
            WHERE address_id = %s
              AND user_id = %s
            FOR UPDATE
        """, (address_id, user_id))

        selected_address = cursor.fetchone()

        if not selected_address:
            connection.rollback()
            return jsonify({
                "error": "Address not found or does not belong to you"
            }), 404

        # ---------------------------------------
        # SAVE ADDRESS SELECTION
        # ---------------------------------------

        cursor.execute("""
            INSERT INTO exchange_address_selections
                (request_id, user_id, address_id)
            VALUES (%s, %s, %s)
            ON DUPLICATE KEY UPDATE
                address_id = VALUES(address_id)
        """, (request_id, user_id, address_id))

        # ---------------------------------------
        # CHECK BOTH USERS' ADDRESS SELECTIONS
        # ---------------------------------------

        cursor.execute("""
            SELECT
                eas.user_id,
                ua.full_name,
                ua.phone,
                ua.address_line1,
                ua.address_line2,
                ua.city,
                ua.state,
                ua.postal_code,
                ua.landmark
            FROM exchange_address_selections eas
            JOIN user_addresses ua
                ON eas.address_id = ua.address_id
            WHERE eas.request_id = %s
        """, (request_id,))

        selections = cursor.fetchall()

        selected_by_user = {
            selection["user_id"]: selection
            for selection in selections
        }

        if requester_id not in selected_by_user or owner_id not in selected_by_user:

            connection.commit()

            return jsonify({
                "message": "Your address has been saved. Waiting for the other participant to select an address.",
                "ready": False
            }), 200

        requester_address = selected_by_user[requester_id]
        owner_address = selected_by_user[owner_id]

        # ---------------------------------------
        # FORMAT ADDRESS SNAPSHOTS
        # ---------------------------------------

        def format_delivery_address(address):

            parts = [
                address["full_name"],
                address["address_line1"],
                address["address_line2"],
                address["landmark"],
                address["city"],
                address["state"],
                address["postal_code"]
            ]

            return ", ".join(
                str(part).strip()
                for part in parts
                if part and str(part).strip()
            )

        requester_address_text = format_delivery_address(
            requester_address
        )

        owner_address_text = format_delivery_address(
            owner_address
        )

        # ---------------------------------------
        # CREATE DELIVERY AND INITIAL HISTORY
        # ---------------------------------------

        def create_delivery(sender_id, receiver_id,
                            sender_address, receiver_address,
                            receiver_phone):

            cursor.execute("""
                INSERT INTO exchange_deliveries (
                    request_id,
                    sender_id,
                    receiver_id,
                    sender_address,
                    receiver_address,
                    receiver_phone,
                    delivery_status
                )
                VALUES (%s, %s, %s, %s, %s, %s, 'Pending')
            """, (
                request_id,
                sender_id,
                receiver_id,
                sender_address,
                receiver_address,
                receiver_phone
            ))

            delivery_id = cursor.lastrowid

            cursor.execute("""
                INSERT INTO delivery_tracking_history (
                    delivery_id,
                    status,
                    description,
                    updated_by
                )
                VALUES (%s, %s, %s, %s)
            """, (
                delivery_id,
                "Pending",
                "Delivery record created.",
                user_id
            ))

        # ---------------------------------------
        # CREDIT EXCHANGE: ONE SHIPMENT
        # Owner sends book to requester.
        # ---------------------------------------

        if exchange["request_type"] == "Credit Exchange":

            create_delivery(
                owner_id,
                requester_id,
                owner_address_text,
                requester_address_text,
                requester_address["phone"]
            )

        # ---------------------------------------
        # DIRECT SWAP: TWO SHIPMENTS
        # ---------------------------------------

        elif exchange["request_type"] == "Direct Swap":

            # Owner sends book to requester.
            create_delivery(
                owner_id,
                requester_id,
                owner_address_text,
                requester_address_text,
                requester_address["phone"]
            )

            # Requester sends book to owner.
            create_delivery(
                requester_id,
                owner_id,
                requester_address_text,
                owner_address_text,
                owner_address["phone"]
            )

        else:
            connection.rollback()
            return jsonify({
                "error": "Unsupported exchange type"
            }), 400

        # ---------------------------------------
        # COMMIT DELIVERY RECORDS AND HISTORY
        # ---------------------------------------

        connection.commit()

        return jsonify({
            "message": "Delivery records created successfully!",
            "ready": True,
            "deliveries_created": (
                1 if exchange["request_type"] == "Credit Exchange" else 2
            )
        }), 201

    except Exception as error:

        if connection:
            connection.rollback()

        print("Prepare exchange deliveries error:", error)

        return jsonify({
            "error": "Could not prepare delivery records"
        }), 500

    finally:

        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()

# =====================================================
# GET DELIVERY DETAILS FOR AN EXCHANGE
# =====================================================

@app.route(
    "/api/exchange-requests/<int:request_id>/deliveries",
    methods=["GET"]
)
@login_required()
def get_exchange_deliveries(request_id):

    user_id = session["user_id"]

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        # Verify that the logged-in user is an exchange participant.
        cursor.execute("""
            SELECT
                er.request_id,
                er.requester_id,
                er.status,
                requested.user_id AS owner_id
            FROM exchange_requests er
            JOIN books requested
                ON er.requested_book_id = requested.book_id
            WHERE er.request_id = %s
        """, (request_id,))

        exchange = cursor.fetchone()

        if not exchange:
            return jsonify({
                "error": "Exchange request not found"
            }), 404

        if user_id not in [
            exchange["requester_id"],
            exchange["owner_id"]
        ]:
            return jsonify({
                "error": "You are not part of this exchange"
            }), 403

        # Fetch shipments for this exchange.
        cursor.execute("""
            SELECT
                delivery_id,
                request_id,
                sender_id,
                receiver_id,
                sender_address,
                receiver_address,
                receiver_phone,
                courier_name,
                tracking_number,
                delivery_status,
                shipped_at,
                delivered_at,
                confirmed_at,
                created_at,
                updated_at
            FROM exchange_deliveries
            WHERE request_id = %s
            ORDER BY delivery_id
        """, (request_id,))

        deliveries = cursor.fetchall()

        return jsonify({
            "request_id": request_id,
            "exchange_status": exchange["status"],
            "deliveries": deliveries,
            "deliveries_count": len(deliveries)
        }), 200

    except Exception as error:

        print("Get exchange deliveries error:", error)

        return jsonify({
            "error": "Could not retrieve delivery details"
        }), 500

    finally:

        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()

# =====================================================
# UPDATE DELIVERY TRACKING DETAILS
# =====================================================

@app.route(
    "/api/deliveries/<int:delivery_id>/tracking",
    methods=["PUT"]
)


@app.route("/api/deliveries/<int:delivery_id>/tracking", methods=["PUT"])
@login_required(require_csrf=True)
def update_delivery_tracking(delivery_id):

    data = request.get_json(silent=True) or {}
    user_id = session["user_id"]

    courier_name = (data.get("courier_name") or "").strip()
    tracking_number = (data.get("tracking_number") or "").strip()
    delivery_status = (data.get("delivery_status") or "").strip()

    allowed_statuses = [
        "Pending",
        "Ready for Pickup",
        "Shipped",
        "In Transit",
        "Delivered",
        "Failed"
    ]

    if delivery_status not in allowed_statuses:
        return jsonify({
            "error": "Invalid delivery status"
        }), 400

    if len(courier_name) > 100 or len(tracking_number) > 150:
        return jsonify({
            "error": "Courier name or tracking number is too long"
        }), 400

    if delivery_status in ["Shipped", "In Transit", "Delivered"]:
        if not courier_name or not tracking_number:
            return jsonify({
                "error": "Courier name and tracking number are required"
            }), 400

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)
        connection.start_transaction()

        cursor.execute("""
            SELECT *
            FROM exchange_deliveries
            WHERE delivery_id = %s
            FOR UPDATE
        """, (delivery_id,))

        delivery = cursor.fetchone()

        if not delivery:
            connection.rollback()
            return jsonify({
                "error": "Delivery record not found"
            }), 404

        # Only the sender can update tracking details.
        if delivery["sender_id"] != user_id:
            connection.rollback()
            return jsonify({
                "error": "Only the sender can update delivery details"
            }), 403
        
        # REQUIRE BOOK VERIFICATION PHOTOS BEFORE SHIPPING
        if delivery_status in ["Ready for Pickup", "Shipped"]:

            cursor.execute("""
                SELECT
                    er.request_type,
                    er.requested_book_id,
                    er.offered_book_id,
                    er.requester_id,
                    b.user_id AS owner_id
                FROM exchange_requests er
                JOIN books b
                    ON er.requested_book_id = b.book_id
                WHERE er.request_id = %s
            """, (delivery["request_id"],))

            exchange = cursor.fetchone()

            if not exchange:
                connection.rollback()
                return jsonify({
                    "error": "Exchange details not found."
                }), 404

            required_photo_types = {
                "Front",
                "Back",
                "Spine",
                "Inside"
            }

            # Book owner must upload four photos of the requested book.
            required_books = [
                (
                    exchange["requested_book_id"],
                    exchange["owner_id"]
                )
            ]

            # In Direct Swap, requester must also upload four
            # photos of the offered book.
            if exchange["request_type"] == "Direct Swap":

                if not exchange["offered_book_id"]:
                    connection.rollback()
                    return jsonify({
                        "error": "Offered book details are missing."
                    }), 400

                required_books.append((
                    exchange["offered_book_id"],
                    exchange["requester_id"]
                ))

            # Check all four photo types for every required book.
            for book_id, expected_uploader_id in required_books:

                cursor.execute("""
                    SELECT photo_type
                    FROM exchange_book_photos
                    WHERE request_id = %s
                      AND book_id = %s
                      AND uploader_id = %s
                """, (
                    delivery["request_id"],
                    book_id,
                    expected_uploader_id
                ))

                uploaded_photos = cursor.fetchall()

                uploaded_types = {
                    photo["photo_type"]
                    for photo in uploaded_photos
                }

                missing_photos = (
                    required_photo_types - uploaded_types
                )

                if missing_photos:

                    connection.rollback()

                    return jsonify({
                        "error": (
                            "Shipping is not allowed until all four "
                            "book verification photos are uploaded: "
                            + ", ".join(sorted(missing_photos))
                        ),
                        "missing_photos": sorted(missing_photos)
                    }), 400


        current_status = delivery["delivery_status"]

        # Confirmed and failed deliveries cannot be updated.
        if current_status in ["Confirmed", "Failed"]:
            connection.rollback()
            return jsonify({
                "error": "This delivery can no longer be updated"
            }), 400

        # Delivery status sequence.
        status_order = {
            "Pending": 0,
            "Ready for Pickup": 1,
            "Shipped": 2,
            "In Transit": 3,
            "Delivered": 4
        }

        # Failed is allowed from any unfinished delivery stage.
        if delivery_status != "Failed":

            if current_status not in status_order:
                connection.rollback()
                return jsonify({
                    "error": "Current delivery status is invalid"
                }), 400

            # Prevent moving backwards.
            if status_order[delivery_status] < status_order[current_status]:
                connection.rollback()
                return jsonify({
                    "error": "You cannot move the delivery status backwards"
                }), 400

            # Allow only one stage at a time.
            if status_order[delivery_status] > status_order[current_status] + 1:
                connection.rollback()
                return jsonify({
                    "error": "Please follow the delivery status sequence"
                }), 400

        # A delivered shipment cannot be changed.
        if current_status == "Delivered" and delivery_status != "Delivered":
            connection.rollback()
            return jsonify({
                "error": "A delivered shipment cannot be moved to another status"
            }), 400

        # Update failed delivery.
        if delivery_status == "Failed":

            cursor.execute("""
                UPDATE exchange_deliveries
                SET courier_name = %s,
                    tracking_number = %s,
                    delivery_status = 'Failed'
                WHERE delivery_id = %s
            """, (
                courier_name or None,
                tracking_number or None,
                delivery_id
            ))

        else:

            cursor.execute("""
                UPDATE exchange_deliveries
                SET courier_name = %s,
                    tracking_number = %s,
                    delivery_status = %s,

                    shipped_at = CASE
                        WHEN %s = 'Shipped' AND shipped_at IS NULL
                        THEN CURRENT_TIMESTAMP
                        ELSE shipped_at
                    END,

                    delivered_at = CASE
                        WHEN %s = 'Delivered' AND delivered_at IS NULL
                        THEN CURRENT_TIMESTAMP
                        ELSE delivered_at
                    END

                WHERE delivery_id = %s
            """, (
                courier_name or None,
                tracking_number or None,
                delivery_status,
                delivery_status,
                delivery_status,
                delivery_id
            ))

        # SAVE DELIVERY STATUS HISTORY
        if delivery_status != current_status:

            status_descriptions = {
                "Pending": "Delivery record created.",
                "Ready for Pickup": "Book is ready for pickup.",
                "Shipped": "Book has been handed over to the courier.",
                "In Transit": "Book is on its way to the destination.",
                "Delivered": "Book has reached its destination.",
                "Failed": "Delivery attempt was unsuccessful."
            }

            cursor.execute("""
                INSERT INTO delivery_tracking_history (
                    delivery_id,
                    status,
                    description,
                    updated_by
                )
                VALUES (%s, %s, %s, %s)
            """, (
                delivery_id,
                delivery_status,
                status_descriptions.get(
                    delivery_status,
                    "Delivery status updated."
                ),
                user_id
            ))
                # SEND DELIVERY STATUS NOTIFICATION
        if delivery_status != current_status:

            notification_messages = {
                "Ready for Pickup": "Your book is ready for pickup.",
                "Shipped": "Your book has been shipped.",
                "In Transit": "Your book is on its way!",
                "Delivered": "Your book has been delivered. Please confirm receipt.",
                "Failed": "The delivery of your book was unsuccessful."
            }

            notification_message = notification_messages.get(
                delivery_status,
                f"Your book delivery status has been updated to {delivery_status}."
            )

            create_notification(
                cursor,
                delivery["receiver_id"],
                notification_message,
                "delivery",
                delivery["request_id"]
            )
        connection.commit()

        return jsonify({
            "message": "Delivery details updated successfully!",
            "delivery_id": delivery_id,
            "delivery_status": delivery_status
        }), 200

    except Exception as error:

        if connection:
            connection.rollback()

        print("Update delivery tracking error:", error)

        return jsonify({
            "error": "Could not update delivery details"
        }), 500

    finally:

        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()


@app.route("/api/deliveries/<int:delivery_id>/location", methods=["POST"])
@login_required(require_csrf=True)
def update_delivery_location(delivery_id):

    data = request.get_json(silent=True) or {}
    user_id = session["user_id"]

    latitude = data.get("latitude")
    longitude = data.get("longitude")

    # Validate GPS coordinates
    try:
        latitude = float(latitude)
        longitude = float(longitude)

        if not (-90 <= latitude <= 90):
            raise ValueError("Invalid latitude")

        if not (-180 <= longitude <= 180):
            raise ValueError("Invalid longitude")

    except (TypeError, ValueError):
        return jsonify({
            "error": "Valid latitude and longitude are required"
        }), 400

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        # Check delivery details
        cursor.execute("""
            SELECT sender_id, receiver_id, delivery_status
            FROM exchange_deliveries
            WHERE delivery_id = %s
        """, (delivery_id,))

        delivery = cursor.fetchone()

        if not delivery:
            return jsonify({
                "error": "Delivery record not found"
            }), 404

        # Only the sender can share GPS location initially
        if delivery["sender_id"] != user_id:
            return jsonify({
                "error": "You are not authorized to share this location"
            }), 403

        # Stop tracking after delivery is completed or failed
        if delivery["delivery_status"] in ["Delivered", "Confirmed", "Failed"]:
            return jsonify({
                "error": "GPS tracking is closed for this delivery"
            }), 400

        # Save GPS coordinates
        cursor.execute("""
            INSERT INTO delivery_live_locations (
                delivery_id,
                latitude,
                longitude
            )
            VALUES (%s, %s, %s)
        """, (
            delivery_id,
            latitude,
            longitude
        ))

        connection.commit()

        return jsonify({
            "message": "GPS location updated successfully",
            "delivery_id": delivery_id,
            "latitude": latitude,
            "longitude": longitude
        }), 200

    except Exception as error:

        if connection:
            connection.rollback()

        print("Update delivery location error:", error)

        return jsonify({
            "error": "Could not update GPS location"
        }), 500

    finally:

        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()


@app.route("/api/deliveries/<int:delivery_id>/location", methods=["GET"])
@login_required()
def get_delivery_location(delivery_id):

    user_id = session["user_id"]

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        # Verify delivery and user access
        cursor.execute("""
            SELECT sender_id, receiver_id, delivery_status
            FROM exchange_deliveries
            WHERE delivery_id = %s
        """, (delivery_id,))

        delivery = cursor.fetchone()

        if not delivery:
            return jsonify({
                "error": "Delivery record not found"
            }), 404

        if user_id not in [
            delivery["sender_id"],
            delivery["receiver_id"]
        ]:
            return jsonify({
                "error": "You are not authorized to view this location"
            }), 403

        # Retrieve latest GPS coordinates
        cursor.execute("""
            SELECT latitude, longitude, recorded_at
            FROM delivery_live_locations
            WHERE delivery_id = %s
            ORDER BY recorded_at DESC, location_id DESC
            LIMIT 1
        """, (delivery_id,))

        location = cursor.fetchone()

        if not location:
            return jsonify({
                "message": "No GPS location available yet",
                "location": None
            }), 200

        if location["recorded_at"]:
            location["recorded_at"] = (
                location["recorded_at"].isoformat()
            )

        return jsonify({
            "delivery_id": delivery_id,
            "delivery_status": delivery["delivery_status"],
            "location": location
        }), 200

    except Exception as error:

        print("Get delivery location error:", error)

        return jsonify({
            "error": "Could not retrieve GPS location"
        }), 500

    finally:

        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()

# =====================================================
# GET DELIVERY TRACKING HISTORY
# =====================================================




@app.route(
    "/api/deliveries/<int:delivery_id>/tracking-history",
    methods=["GET"]
)
@login_required()
def get_delivery_tracking_history(delivery_id):

    user_id = session["user_id"]

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        # Check whether the delivery exists
        cursor.execute("""
            SELECT sender_id, receiver_id
            FROM exchange_deliveries
            WHERE delivery_id = %s
        """, (delivery_id,))

        delivery = cursor.fetchone()

        if not delivery:
            return jsonify({
                "error": "Delivery record not found"
            }), 404

        # Check whether the logged-in user belongs to this delivery
        if user_id not in [
            delivery["sender_id"],
            delivery["receiver_id"]
        ]:
            return jsonify({
                "error": "You are not part of this delivery"
            }), 403

        # Retrieve tracking history
        cursor.execute("""
            SELECT
                event_id,
                status,
                description,
                updated_by,
                created_at
            FROM delivery_tracking_history
            WHERE delivery_id = %s
            ORDER BY created_at ASC, event_id ASC
        """, (delivery_id,))

        history = cursor.fetchall()

        # Convert database timestamps into JSON-friendly strings
        for event in history:
            if event["created_at"]:
                event["created_at"] = event["created_at"].strftime(
                    "%Y-%m-%dT%H:%M:%S"
                )

        return jsonify({
            "delivery_id": delivery_id,
            "history": history
        }), 200

    except Exception as error:

        print("Get delivery tracking history error:", error)

        return jsonify({
            "error": "Could not retrieve tracking history"
        }), 500

    finally:

        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()


# =====================================================
# RECEIVER CONFIRMS DELIVERY
# =====================================================


@app.route(
    "/api/deliveries/<int:delivery_id>/confirm",
    methods=["POST"]
)
@login_required(require_csrf=True)
def confirm_delivery_receipt(delivery_id):

    user_id = session["user_id"]

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)
        connection.start_transaction()

        cursor.execute("""
            SELECT
                d.*,
                er.status AS exchange_status
            FROM exchange_deliveries d
            JOIN exchange_requests er
                ON d.request_id = er.request_id
            WHERE d.delivery_id = %s
            FOR UPDATE
        """, (delivery_id,))

        delivery = cursor.fetchone()

        if not delivery:
            connection.rollback()
            return jsonify({
                "error": "Delivery record not found"
            }), 404

        # Only the receiver can confirm receipt.
        if delivery["receiver_id"] != user_id:
            connection.rollback()
            return jsonify({
                "error": "Only the receiver can confirm this delivery"
            }), 403

        if delivery["exchange_status"] != "Accepted":
            connection.rollback()
            return jsonify({
                "error": "This exchange is no longer active"
            }), 400

        if delivery["delivery_status"] == "Confirmed":
            connection.rollback()
            return jsonify({
                "error": "This delivery has already been confirmed"
            }), 400

        if delivery["delivery_status"] != "Delivered":
            connection.rollback()
            return jsonify({
                "error": "You can confirm receipt only after the shipment is marked Delivered"
            }), 400

        # UPDATE DELIVERY STATUS TO CONFIRMED
        cursor.execute("""
            UPDATE exchange_deliveries
            SET delivery_status = 'Confirmed',
                confirmed_at = CURRENT_TIMESTAMP
            WHERE delivery_id = %s
              AND delivery_status = 'Delivered'
        """, (delivery_id,))

        if cursor.rowcount != 1:
            connection.rollback()
            return jsonify({
                "error": "Could not confirm this delivery"
            }), 409

        # SAVE CONFIRMED STATUS IN TRACKING HISTORY
        cursor.execute("""
            INSERT INTO delivery_tracking_history (
                delivery_id,
                status,
                description,
                updated_by
            )
            VALUES (%s, %s, %s, %s)
        """, (
            delivery_id,
            "Confirmed",
            "Receiver has confirmed successful book delivery.",
            user_id
        ))
                # NOTIFY SENDER THAT RECEIVER CONFIRMED DELIVERY
        create_notification(
            cursor,
            delivery["sender_id"],
            "The receiver has confirmed successful delivery of your book!",
            "delivery",
            delivery["request_id"]
        )
        connection.commit()

        return jsonify({
            "message": "Book delivery confirmed successfully!",
            "delivery_id": delivery_id,
            "delivery_status": "Confirmed"
        }), 200

    except Exception as error:

        if connection:
            connection.rollback()

        print("Confirm delivery receipt error:", error)

        return jsonify({
            "error": "Could not confirm delivery"
        }), 500

    finally:

        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()

# =====================================================
# CONFIRM EXCHANGE COMPLETION
# =====================================================

@app.route("/api/exchange-requests/<int:request_id>/confirm", methods=["POST"])
@login_required(require_csrf=True)
def confirm_exchange_completion(request_id):

    data = request.get_json(silent=True) or {}
    user_id = session["user_id"]

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)
        connection.start_transaction()

        cursor.execute("""
            SELECT
                er.*,
                requested.user_id AS owner_id
            FROM exchange_requests er
            JOIN books requested
                ON er.requested_book_id = requested.book_id
            WHERE er.request_id = %s
            FOR UPDATE
        """, (request_id,))

        exchange = cursor.fetchone()

        if not exchange:
            connection.rollback()
            return jsonify({
                "error": "Exchange request not found"
            }), 404

        if exchange["status"] != "Accepted":
            connection.rollback()
            return jsonify({
                "error": "Only accepted exchanges can be confirmed"
            }), 400

        requester_id = exchange["requester_id"]
        owner_id = exchange["owner_id"]

        if user_id not in [requester_id, owner_id]:
            connection.rollback()
            return jsonify({
                "error": "You are not part of this exchange"
            }), 403
        
        # ---------------------------------------
        # VERIFY ALL REQUIRED DELIVERIES
        # ---------------------------------------

        cursor.execute("""
            SELECT
                delivery_id,
                sender_id,
                receiver_id,
                delivery_status
            FROM exchange_deliveries
            WHERE request_id = %s
            FOR UPDATE
        """, (request_id,))

        delivery_records = cursor.fetchall()

        # Determine the required shipment directions.
        if exchange["request_type"] == "Direct Swap":

            expected_deliveries = {
                (requester_id, owner_id),
                (owner_id, requester_id)
            }

        else:

            expected_deliveries = {
                (owner_id, requester_id)
            }

        actual_deliveries = {
            (delivery["sender_id"], delivery["receiver_id"])
            for delivery in delivery_records
        }

        # Ensure every required shipment exists.
        if (
            len(delivery_records) != len(expected_deliveries)
            or actual_deliveries != expected_deliveries
        ):
            connection.rollback()
            return jsonify({
                "error": "Required delivery records have not been created yet."
            }), 409

        # Every shipment must be confirmed by its receiver.
        if any(
            delivery["delivery_status"] != "Confirmed"
            for delivery in delivery_records
        ):
            connection.rollback()
            return jsonify({
                "error": "All required book deliveries must be confirmed before completing the exchange."
            }), 409

        # ---------------------------------------
        # VERIFY ALL REQUIRED DELIVERIES
        # BEFORE EXCHANGE CONFIRMATION
        # ---------------------------------------

        cursor.execute("""
            SELECT
                sender_id,
                receiver_id,
                delivery_status
            FROM exchange_deliveries
            WHERE request_id = %s
            FOR UPDATE
        """, (request_id,))

        delivery_records = cursor.fetchall()

        # Define the required shipment directions.
        if exchange["request_type"] == "Credit Exchange":

            expected_deliveries = {
                (owner_id, requester_id)
            }

        else:  # Direct Swap

            expected_deliveries = {
                (owner_id, requester_id),
                (requester_id, owner_id)
            }

        actual_deliveries = {
            (delivery["sender_id"], delivery["receiver_id"])
            for delivery in delivery_records
        }

        # Ensure all required shipment records exist.
        if (
            len(delivery_records) != len(expected_deliveries)
            or actual_deliveries != expected_deliveries
        ):
            connection.rollback()
            return jsonify({
                "error": "Required delivery records are missing. Please complete delivery preparation first."
            }), 400

        # Every required shipment must be confirmed by its receiver.
        if any(
            delivery["delivery_status"] != "Confirmed"
            for delivery in delivery_records
        ):
            connection.rollback()
            return jsonify({
                "error": "All books must be delivered and confirmed by their receivers before completing the exchange."
            }), 400


        if user_id == requester_id:
            if exchange["requester_confirmed"]:
                connection.rollback()
                return jsonify({
                    "error": "You have already confirmed this exchange"
                }), 400

            cursor.execute("""
                UPDATE exchange_requests
                SET requester_confirmed = TRUE
                WHERE request_id = %s
            """, (request_id,))

        else:
            if exchange["owner_confirmed"]:
                connection.rollback()
                return jsonify({
                    "error": "You have already confirmed this exchange"
                }), 400

            cursor.execute("""
                UPDATE exchange_requests
                SET owner_confirmed = TRUE
                WHERE request_id = %s
            """, (request_id,))

        cursor.execute("""
            SELECT requester_confirmed, owner_confirmed
            FROM exchange_requests
            WHERE request_id = %s
        """, (request_id,))

        confirmations = cursor.fetchone()

        completed = (
            confirmations["requester_confirmed"]
            and confirmations["owner_confirmed"]
        )

        if completed:
                        # Verify that the one requested book is still reserved.
            cursor.execute("""
                SELECT status
                FROM books
                WHERE book_id = %s
                FOR UPDATE
            """, (exchange["requested_book_id"],))

            requested_book = cursor.fetchone()

            if not requested_book or requested_book["status"] != "Reserved":
                connection.rollback()
                return jsonify({
                    "error": "The requested book is not reserved for this exchange."
                }), 409

            # Direct Swap must have both books reserved.
            if exchange["request_type"] == "Direct Swap":

                cursor.execute("""
                    SELECT status
                    FROM books
                    WHERE book_id = %s
                    FOR UPDATE
                """, (exchange["offered_book_id"],))

                offered_book = cursor.fetchone()

                if not offered_book or offered_book["status"] != "Reserved":
                    connection.rollback()
                    return jsonify({
                        "error": "The offered book is not reserved for this exchange."
                    }), 409

            # Lock both credit accounts in a consistent order.
            if exchange["request_type"] == "Credit Exchange":

                ensure_credit_account(cursor, requester_id)
                ensure_credit_account(cursor, owner_id)

                cursor.execute("""
                    SELECT user_id, balance, reserved_balance
                    FROM credits
                    WHERE user_id IN (%s, %s)
                    ORDER BY user_id
                    FOR UPDATE
                """, (requester_id, owner_id))

                accounts = {
                    account["user_id"]: account
                    for account in cursor.fetchall()
                }

                requester_account = accounts[requester_id]

                if (
                    requester_account["reserved_balance"] < CREDIT_COST
                    or requester_account["balance"] < CREDIT_COST
                ):
                    connection.rollback()
                    return jsonify({
                        "error": "Reserved credit balance is insufficient. Please contact support."
                    }), 409

                # Deduct 5 credits from the requester and release the hold.
                cursor.execute("""
                    UPDATE credits
                    SET balance = balance - %s,
                        reserved_balance = reserved_balance - %s
                    WHERE user_id = %s
                """, (CREDIT_COST, CREDIT_COST, requester_id))

                # Give 5 credits to the book owner.
                cursor.execute("""
                    UPDATE credits
                    SET balance = balance + %s
                    WHERE user_id = %s
                """, (CREDIT_COST, owner_id))

                # Record the requester's spending.
                cursor.execute("""
                    INSERT INTO transactions
                    (
                        user_id, request_id, transaction_type,
                        amount, description
                    )
                    VALUES (%s, %s, 'Spent', %s, %s)
                """, (
                    requester_id,
                    request_id,
                    CREDIT_COST,
                    "Credits used for a completed Credit Exchange"
                ))

                # Record the owner's earnings.
                cursor.execute("""
                    INSERT INTO transactions
                    (
                        user_id, request_id, transaction_type,
                        amount, description
                    )
                    VALUES (%s, %s, 'Earned', %s, %s)
                """, (
                    owner_id,
                    request_id,
                    CREDIT_COST,
                    "Credits earned from a completed Credit Exchange"
                ))

            # Mark the requested book as exchanged.
            cursor.execute("""
                UPDATE books
                SET status = 'Exchanged'
                WHERE book_id = %s
            """, (exchange["requested_book_id"],))

            # For Direct Swap, mark the offered book as exchanged too.
            if exchange["request_type"] == "Direct Swap":
                cursor.execute("""
                    UPDATE books
                    SET status = 'Exchanged'
                    WHERE book_id = %s
                """, (exchange["offered_book_id"],))

            cursor.execute("""
                UPDATE exchange_requests
                SET status = 'Completed'
                WHERE request_id = %s
                  AND status = 'Accepted'
            """, (request_id,))

        # ---------------------------------------
        # NOTIFY BOTH USERS WHEN EXCHANGE COMPLETES
        # ---------------------------------------

        if completed:

            create_notification(
                cursor,
                requester_id,
                "Your book exchange has been completed successfully!",
                "exchange_completed",
                request_id
            )

            create_notification(
                cursor,
                owner_id,
                "Your book exchange has been completed successfully!",
                "exchange_completed",
                request_id
            )

        connection.commit()

        return jsonify({
            "message": (
                "Exchange completed successfully!"
                if completed
                else "Your confirmation has been recorded. Waiting for the other user."
            ),
            "request_id": request_id,
            "requester_confirmed": bool(confirmations["requester_confirmed"]),
            "owner_confirmed": bool(confirmations["owner_confirmed"]),
            "status": "Completed" if completed else "Accepted"
        }), 200

    except Exception as error:
        if connection:
            connection.rollback()

        print("Confirm exchange error:", error)

        return jsonify({
            "error": "Could not confirm exchange completion"
        }), 500

    finally:
        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()


# =====================================================
# SUBMIT USER AND BOOK REVIEW API
# =====================================================

@app.route("/api/reviews", methods=["POST"])
@login_required(require_csrf=True)
def submit_review():

    data = request.get_json(silent=True) or {}

    user_id = session["user_id"]
    request_id = data.get("request_id")
    rating = data.get("rating")
    comment = (data.get("comment") or "").strip()
    book_rating = data.get("book_rating")
    book_comment = (data.get("book_comment") or "").strip()

    # Validate required IDs and user rating.
    try:
        request_id = int(request_id)
        rating = int(rating)

        if request_id <= 0:
            raise ValueError()

        if rating < 1 or rating > 5:
            raise ValueError()

        if book_rating is not None:
            book_rating = int(book_rating)

            if book_rating < 1 or book_rating > 5:
                raise ValueError()

    except (ValueError, TypeError):
        return jsonify({
            "error": "Please provide valid IDs and a user rating between 1 and 5."
        }), 400

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)
        connection.start_transaction()

        # Get exchange details and identify both participants.
        cursor.execute("""
            SELECT
                er.request_id,
                er.requester_id,
                er.requested_book_id,
                er.offered_book_id,
                er.request_type,
                er.status,
                requested.user_id AS owner_id
            FROM exchange_requests er
            JOIN books requested
                ON er.requested_book_id = requested.book_id
            WHERE er.request_id = %s
            FOR UPDATE
        """, (request_id,))

        exchange = cursor.fetchone()

        if not exchange:
            connection.rollback()
            return jsonify({
                "error": "Exchange request not found."
            }), 404

        # Reviews are allowed only after completion.
        if exchange["status"] != "Completed":
            connection.rollback()
            return jsonify({
                "error": "You can review only completed exchanges."
            }), 400

        requester_id = exchange["requester_id"]
        owner_id = exchange["owner_id"]

        # Determine whom and which book this user should review.
        if user_id == requester_id:

            reviewed_user_id = owner_id
            reviewed_book_id = exchange["requested_book_id"]

        elif user_id == owner_id:

            reviewed_user_id = requester_id

            if exchange["request_type"] == "Direct Swap":
                reviewed_book_id = exchange["offered_book_id"]
            else:
                # Credit Exchange owner receives no book.
                reviewed_book_id = None

        else:
            connection.rollback()
            return jsonify({
                "error": "You are not part of this exchange."
            }), 403

        # A received book must have a book rating.
        if reviewed_book_id is not None and book_rating is None:
            connection.rollback()
            return jsonify({
                "error": "Please provide a rating for the book you received."
            }), 400

        # The user who received no book cannot submit a book rating.
        if reviewed_book_id is None:
            book_rating = None
            book_comment = None

        # Insert the review.
        cursor.execute("""
            INSERT INTO reviews
            (
                reviewer_id,
                reviewed_user_id,
                reviewed_book_id,
                request_id,
                rating,
                book_rating,
                comment,
                book_comment
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
        """, (
            user_id,
            reviewed_user_id,
            reviewed_book_id,
            request_id,
            rating,
            book_rating,
            comment or None,
            book_comment or None
        ))

        review_id = cursor.lastrowid

        connection.commit()

        return jsonify({
            "message": "Review submitted successfully!",
            "review_id": review_id,
            "reviewed_user_id": reviewed_user_id,
            "reviewed_book_id": reviewed_book_id
        }), 201

    except mysql.connector.IntegrityError as error:

        if connection:
            connection.rollback()

        if error.errno == 1062:
            return jsonify({
                "error": "You have already submitted a review for this exchange."
            }), 409

        print("Review integrity error:", error)

        return jsonify({
            "error": "Could not save review."
        }), 400

    except Exception as error:

        if connection:
            connection.rollback()

        print("Submit review error:", error)

        return jsonify({
            "error": "Could not submit review."
        }), 500

    finally:
        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()


# =====================================================
# GET USER REVIEWS API
# =====================================================

@app.route("/api/reviews/user/<int:user_id>", methods=["GET"])
def get_user_reviews(user_id):

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        cursor.execute("""
            SELECT
                r.review_id,
                r.rating,
                r.comment,
                r.created_at,
                reviewer.name AS reviewer_name
            FROM reviews r
            JOIN users reviewer
                ON r.reviewer_id = reviewer.user_id
            WHERE r.reviewed_user_id = %s
            ORDER BY r.created_at DESC
        """, (user_id,))

        reviews = cursor.fetchall()

        cursor.execute("""
            SELECT
                COUNT(*) AS total_reviews,
                ROUND(AVG(rating), 1) AS average_rating
            FROM reviews
            WHERE reviewed_user_id = %s
        """, (user_id,))

        summary = cursor.fetchone()

        return jsonify({
            "average_rating": float(summary["average_rating"] or 0),
            "total_reviews": summary["total_reviews"],
            "reviews": reviews
        }), 200

    except Exception as error:

        print("Get user reviews error:", error)

        return jsonify({
            "error": "Could not retrieve user reviews."
        }), 500

    finally:
        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()


# =====================================================
# GET BOOK REVIEWS API
# =====================================================

@app.route("/api/reviews/book/<int:book_id>", methods=["GET"])
def get_book_reviews(book_id):

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        cursor.execute("""
            SELECT
                r.review_id,
                r.book_rating AS rating,
                r.book_comment AS comment,
                r.created_at,
                reviewer.name AS reviewer_name
            FROM reviews r
            JOIN users reviewer
                ON r.reviewer_id = reviewer.user_id
            WHERE r.reviewed_book_id = %s
              AND r.book_rating IS NOT NULL
            ORDER BY r.created_at DESC
        """, (book_id,))

        reviews = cursor.fetchall()

        cursor.execute("""
            SELECT
                COUNT(*) AS total_reviews,
                ROUND(AVG(book_rating), 1) AS average_rating
            FROM reviews
            WHERE reviewed_book_id = %s
              AND book_rating IS NOT NULL
        """, (book_id,))

        summary = cursor.fetchone()

        return jsonify({
            "average_rating": float(summary["average_rating"] or 0),
            "total_reviews": summary["total_reviews"],
            "reviews": reviews
        }), 200

    except Exception as error:

        print("Get book reviews error:", error)

        return jsonify({
            "error": "Could not retrieve book reviews."
        }), 500

    finally:
        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()


# ==================================================
# NOTIFICATIONS API
# ==================================================

# Get all notifications for a user
@app.route("/api/notifications/<int:user_id>", methods=["GET"])
@login_required()
def get_notifications(user_id):

    if user_id != session["user_id"]:
        return jsonify({
            "error": "You are not authorized to view these notifications."
        }), 403

    conn = None
    cursor = None

    try:
        conn = get_db_connection()
        cursor = conn.cursor(dictionary=True)

        cursor.execute("""
            SELECT
                notification_id,
                user_id,
                message,
                notification_type,
                related_request_id,
                is_read,
                created_at
            FROM notifications
            WHERE user_id = %s
            ORDER BY created_at DESC
        """, (session["user_id"],))

        notifications = cursor.fetchall()

        for notification in notifications:
            if notification.get("created_at"):
                notification["created_at"] = notification["created_at"].strftime(
                    "%Y-%m-%dT%H:%M:%S+05:30"
                )

        return jsonify(notifications), 200

    except Exception as error:
        print("Get notifications error:", error)

        return jsonify({
            "error": "Unable to fetch notifications"
        }), 500

    finally:
        if cursor:
            cursor.close()

        if conn and conn.is_connected():
            conn.close()

# Get unread notification count
@app.route("/api/notifications/unread-count/<int:user_id>", methods=["GET"])
@login_required()
def get_unread_notification_count(user_id):

    if user_id != session["user_id"]:
        return jsonify({
            "error": "You are not authorized to view this information."
        }), 403

    conn = None
    cursor = None

    try:
        conn = get_db_connection()
        cursor = conn.cursor(dictionary=True)

        cursor.execute("""
            SELECT COUNT(*) AS unread_count
            FROM notifications
            WHERE user_id = %s AND is_read = 0
        """, (session["user_id"],))

        result = cursor.fetchone()

        return jsonify(result), 200

    except Exception as error:
        print("Unread count error:", error)

        return jsonify({
            "error": "Unable to fetch unread count"
        }), 500

    finally:
        if cursor:
            cursor.close()

        if conn and conn.is_connected():
            conn.close()


# Mark one notification as read
@app.route("/api/notifications/read/<int:notification_id>", methods=["PUT"])
@login_required(require_csrf=True)
def mark_notification_read(notification_id):

    conn = None
    cursor = None

    try:
        conn = get_db_connection()
        cursor = conn.cursor()

        # Check that this notification belongs to the logged-in user.
        cursor.execute("""
            SELECT notification_id
            FROM notifications
            WHERE notification_id = %s
              AND user_id = %s
        """, (notification_id, session["user_id"]))

        notification = cursor.fetchone()

        if not notification:
            return jsonify({
                "error": "Notification not found or access denied."
            }), 404

        # Mark only this notification as read.
        cursor.execute("""
            UPDATE notifications
            SET is_read = 1
            WHERE notification_id = %s
              AND user_id = %s
        """, (notification_id, session["user_id"]))

        conn.commit()

        return jsonify({
            "message": "Notification marked as read."
        }), 200

    except Exception as error:
        if conn:
            conn.rollback()

        print("Mark notification read error:", error)

        return jsonify({
            "error": "Unable to mark notification as read."
        }), 500

    finally:
        if cursor:
            cursor.close()

        if conn and conn.is_connected():
            conn.close()

# Mark all notifications as read
@app.route("/api/notifications/read-all/<int:user_id>", methods=["PUT"])
@login_required(require_csrf=True)
def mark_all_notifications_read(user_id):

    if user_id != session["user_id"]:
        return jsonify({
            "error": "You are not authorized to update these notifications."
        }), 403

    conn = None
    cursor = None

    try:
        conn = get_db_connection()
        cursor = conn.cursor()

        cursor.execute("""
            UPDATE notifications
            SET is_read = 1
            WHERE user_id = %s
        """, (session["user_id"],))

        conn.commit()

        return jsonify({
            "message": "All notifications marked as read"
        }), 200

    except Exception as error:
        if conn:
            conn.rollback()

        print("Mark all notifications read error:", error)

        return jsonify({
            "error": "Unable to update notifications"
        }), 500

    finally:
        if cursor:
            cursor.close()

        if conn and conn.is_connected():
            conn.close()

# =====================================================
# RUN FLASK SERVER
# =====================================================




@app.route(
    "/api/deliveries/<int:delivery_id>/gps",
    methods=["POST"]
)
@login_required()
def update_delivery_gps(delivery_id):

    user_id = session["user_id"]

    connection = None
    cursor = None

    try:
        data = request.get_json()

        if not data:
            return jsonify({"error": "GPS data is required"}), 400

        latitude = data.get("latitude")
        longitude = data.get("longitude")

        if latitude is None or longitude is None:
            return jsonify({
                "error": "Latitude and longitude are required"
            }), 400

        latitude = float(latitude)
        longitude = float(longitude)

        if not (-90 <= latitude <= 90):
            return jsonify({"error": "Invalid latitude"}), 400

        if not (-180 <= longitude <= 180):
            return jsonify({"error": "Invalid longitude"}), 400

        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        cursor.execute("""
            SELECT sender_id, receiver_id, delivery_status
            FROM exchange_deliveries
            WHERE delivery_id = %s
        """, (delivery_id,))

        delivery = cursor.fetchone()

        if not delivery:
            return jsonify({
                "error": "Delivery record not found"
            }), 404

        # Only the sender can share the parcel's GPS location
        if user_id != delivery["sender_id"]:
            return jsonify({
                "error": "Only the sender can share GPS location"
            }), 403

        if delivery["delivery_status"] in [
            "Delivered", "Confirmed", "Failed"
        ]:
            return jsonify({
                "error": "GPS sharing is unavailable for this delivery"
            }), 400

        # Update the latest GPS location
        cursor.execute("""
            UPDATE exchange_deliveries
            SET
                current_latitude = %s,
                current_longitude = %s,
                gps_updated_at = NOW(),
                gps_sharing_active = 1
            WHERE delivery_id = %s
        """, (latitude, longitude, delivery_id))

        # Save location history
        cursor.execute("""
            INSERT INTO delivery_gps_history (
                delivery_id,
                latitude,
                longitude
            )
            VALUES (%s, %s, %s)
        """, (delivery_id, latitude, longitude))

        connection.commit()

        return jsonify({
            "message": "GPS location updated successfully",
            "delivery_id": delivery_id,
            "latitude": latitude,
            "longitude": longitude
        }), 200

    except Exception as error:

        if connection:
            connection.rollback()

        print("Update delivery GPS error:", error)

        return jsonify({
            "error": "Could not update GPS location"
        }), 500

    finally:

        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()


@app.route(
    "/api/deliveries/<int:delivery_id>/gps",
    methods=["GET"]
)
@login_required()
def get_delivery_gps(delivery_id):

    user_id = session["user_id"]

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        cursor.execute("""
            SELECT
                sender_id,
                receiver_id,
                current_latitude,
                current_longitude,
                gps_updated_at,
                gps_sharing_active
            FROM exchange_deliveries
            WHERE delivery_id = %s
        """, (delivery_id,))

        delivery = cursor.fetchone()

        if not delivery:
            return jsonify({
                "error": "Delivery record not found"
            }), 404

        # Only participants can view the delivery location
        if user_id not in [
            delivery["sender_id"],
            delivery["receiver_id"]
        ]:
            return jsonify({
                "error": "You are not part of this delivery"
            }), 403

        updated_at = delivery["gps_updated_at"]

        if updated_at:
            updated_at = updated_at.strftime("%Y-%m-%dT%H:%M:%S")

        return jsonify({
            "delivery_id": delivery_id,
            "latitude": float(delivery["current_latitude"])
                if delivery["current_latitude"] is not None else None,
            "longitude": float(delivery["current_longitude"])
                if delivery["current_longitude"] is not None else None,
            "gps_updated_at": updated_at,
            "gps_sharing_active": bool(delivery["gps_sharing_active"])
        }), 200

    except Exception as error:

        print("Get delivery GPS error:", error)

        return jsonify({
            "error": "Could not retrieve GPS location"
        }), 500

    finally:

        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()


@app.route(
    "/api/deliveries/<int:delivery_id>/gps/stop",
    methods=["POST"]
)
@login_required()
def stop_delivery_gps(delivery_id):

    user_id = session["user_id"]

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        cursor.execute("""
            SELECT sender_id
            FROM exchange_deliveries
            WHERE delivery_id = %s
        """, (delivery_id,))

        delivery = cursor.fetchone()

        if not delivery:
            return jsonify({
                "error": "Delivery record not found"
            }), 404

        if user_id != delivery["sender_id"]:
            return jsonify({
                "error": "Only the sender can stop GPS sharing"
            }), 403

        cursor.execute("""
            UPDATE exchange_deliveries
            SET gps_sharing_active = 0
            WHERE delivery_id = %s
        """, (delivery_id,))

        connection.commit()

        return jsonify({
            "message": "GPS sharing stopped successfully"
        }), 200

    except Exception as error:

        if connection:
            connection.rollback()

        print("Stop delivery GPS error:", error)

        return jsonify({
            "error": "Could not stop GPS sharing"
        }), 500

    finally:

        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()


@app.route(
    "/api/deliveries/<int:delivery_id>/gps-history",
    methods=["GET"]
)
@login_required()
def get_delivery_gps_history(delivery_id):

    user_id = session["user_id"]

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        # Verify delivery and user access
        cursor.execute("""
            SELECT sender_id, receiver_id
            FROM exchange_deliveries
            WHERE delivery_id = %s
        """, (delivery_id,))

        delivery = cursor.fetchone()

        if not delivery:
            return jsonify({
                "error": "Delivery record not found"
            }), 404

        if user_id not in [
            delivery["sender_id"],
            delivery["receiver_id"]
        ]:
            return jsonify({
                "error": "You are not part of this delivery"
            }), 403

        # Retrieve GPS location history
        cursor.execute("""
            SELECT
                location_id,
                latitude,
                longitude,
                recorded_at
            FROM delivery_gps_history
            WHERE delivery_id = %s
            ORDER BY recorded_at ASC, location_id ASC
        """, (delivery_id,))

        history = cursor.fetchall()

        for location in history:
            location["latitude"] = float(location["latitude"])
            location["longitude"] = float(location["longitude"])

            if location["recorded_at"]:
                location["recorded_at"] = (
                    location["recorded_at"].strftime(
                        "%Y-%m-%dT%H:%M:%S"
                    )
                )

        return jsonify({
            "delivery_id": delivery_id,
            "history": history
        }), 200

    except Exception as error:

        print("Get delivery GPS history error:", error)

        return jsonify({
            "error": "Could not retrieve GPS history"
        }), 500

    finally:

        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()


# =========================================
# BOOKLOOP ADMIN LOGIN
# =========================================

@app.route("/api/admin/login", methods=["POST"])
def admin_login():

    data = request.get_json(silent=True) or {}

    email = (data.get("email") or "").strip().lower()
    password = data.get("password")

    if not email or not password:
        return jsonify({
            "error": "Email and password are required"
        }), 400

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        cursor.execute("""
            SELECT user_id, name, email, password,
                   email_verified, role
            FROM users
            WHERE email = %s
        """, (email,))

        admin = cursor.fetchone()

        # Verify account and password.
        if admin is None or not check_password_hash(
            admin["password"], password
        ):
            return jsonify({
                "error": "Invalid email or password"
            }), 401

        # Only administrators can access this login.
        if admin["role"] != "admin":
            return jsonify({
                "error": "You are not authorized to access the admin panel."
            }), 403

        if not admin["email_verified"]:
            return jsonify({
                "error": "Please verify your email first."
            }), 403

        # Create a fresh admin session.
        session.clear()

        session["user_id"] = admin["user_id"]
        session["role"] = "admin"
        session["csrf_token"] = secrets.token_urlsafe(32)
        session.permanent = True

        return jsonify({
            "message": "Admin login successful!",
            "csrf_token": session["csrf_token"],
            "admin": {
                "user_id": admin["user_id"],
                "name": admin["name"],
                "email": admin["email"],
                "role": admin["role"]
            }
        }), 200

    except Exception as error:

        print("Admin login error:", error)

        return jsonify({
            "error": "Unable to process admin login."
        }), 500

    finally:

        if cursor:
            cursor.close()

        if connection and connection.is_connected():
            connection.close()



# =========================================
# BOOKLOOP ADMIN LOGOUT
# =========================================

@app.route("/api/admin/logout", methods=["POST"])
def admin_logout():

    # Only logged-in administrators can logout here.
    if "user_id" not in session or session.get("role") != "admin":
        return jsonify({
            "error": "Unauthorized access."
        }), 401

    # Verify the CSRF token.
    csrf_token = request.headers.get("X-CSRF-Token", "")
    session_token = session.get("csrf_token", "")

    if not csrf_token or not session_token or not secrets.compare_digest(
        csrf_token, session_token
    ):
        return jsonify({
            "error": "Invalid security token. Please refresh and try again."
        }), 403

    # Clear the admin session.
    session.clear()

    return jsonify({
        "message": "Admin logged out successfully."
    }), 200

# =========================================
# BOOKLOOP ADMIN LOGIN PAGE
# =========================================

@app.route("/admin")
def admin_login_page():
    if "user_id" in session and session.get("role") == "admin":
        return redirect("/admin/dashboard")

    return send_from_directory(
        os.path.dirname(app.root_path),
        "admin.html"
    )

# =========================================
# BOOKLOOP ADMIN DASHBOARD ROUTE
# =========================================


# =========================================
# BOOKLOOP ADMIN DASHBOARD PAGE
# =========================================

@app.route("/admin/dashboard")
def admin_dashboard():

    # Check whether an admin is logged in.
    if "user_id" not in session or session.get("role") != "admin":
        return redirect("/admin")

    return send_from_directory(app.root_path, "admin_dashboard.html")


# =========================================
# BOOKLOOP ADMIN STATIC FILES
# =========================================
@app.route("/admin.css")
def admin_css():
    return send_from_directory(
        os.path.dirname(app.root_path),
        "admin.css"
    )


@app.route("/admin.js")
def admin_js():
    return send_from_directory(
        os.path.dirname(app.root_path),
        "admin.js"
    )


@app.route("/admin_dashboard.css")
def admin_dashboard_css():
    return send_from_directory(app.root_path, "admin_dashboard.css")


@app.route("/admin_dashboard.js")
def admin_dashboard_js():
    return send_from_directory(app.root_path, "admin_dashboard.js")


# =========================================
# ADMIN DASHBOARD DATA API
# =========================================


@app.route("/api/admin/dashboard-data", methods=["GET"])
def admin_dashboard_data():

    # Verify admin session
    if "user_id" not in session or session.get("role") != "admin":
        return jsonify({"error": "Unauthorized access."}), 401

    connection = None
    cursor = None

    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)

        # Total users
        cursor.execute("""
            SELECT COUNT(*) AS total_users
            FROM users
            WHERE role = 'user'
        """)
        total_users = cursor.fetchone()["total_users"]

        # Total books
        cursor.execute("SELECT COUNT(*) AS total_books FROM books")
        total_books = cursor.fetchone()["total_books"]

        # Total exchanges
        cursor.execute("""
            SELECT COUNT(*) AS total_exchanges
            FROM exchange_requests
        """)
        total_exchanges = cursor.fetchone()["total_exchanges"]

        # Pending deliveries
        cursor.execute("""
            SELECT COUNT(*) AS pending_deliveries
            FROM exchange_deliveries
            WHERE delivery_status = 'Pending'
        """)
        pending_deliveries = cursor.fetchone()["pending_deliveries"]

        # Recent users
        cursor.execute("""
            SELECT user_id, name, email, role
            FROM users
            ORDER BY created_at DESC
            LIMIT 20
        """)
        users = cursor.fetchall()

        # Recent books
        cursor.execute("""
            SELECT b.book_id, b.title,
                   u.name AS owner, b.status
            FROM books b
            LEFT JOIN users u ON b.user_id = u.user_id
            ORDER BY b.created_at DESC
            LIMIT 20
        """)
        books = cursor.fetchall()

        # Recent exchanges
        cursor.execute("""
            SELECT er.request_id,
                   u.name AS requester,
                   b.title AS book,
                   er.status
            FROM exchange_requests er
            LEFT JOIN users u ON er.requester_id = u.user_id
            LEFT JOIN books b ON er.requested_book_id = b.book_id
            ORDER BY er.created_at DESC
            LIMIT 20
        """)
        exchanges = cursor.fetchall()

        # Recent deliveries
        cursor.execute("""
            SELECT delivery_id, request_id, delivery_status
            FROM exchange_deliveries
            ORDER BY created_at DESC
            LIMIT 20
        """)
        deliveries = cursor.fetchall()

        # Total reviews and average ratings
        cursor.execute("""
            SELECT
                COUNT(*) AS total_reviews,
                ROUND(AVG(rating), 2) AS average_user_rating,
                ROUND(AVG(book_rating), 2) AS average_book_rating
            FROM reviews
        """)
        review_stats = cursor.fetchone()

        # Recent reviews with reviewer, reviewed user and book details
        cursor.execute("""
            SELECT
                r.review_id,
                r.reviewer_id,
                u1.name AS reviewer_name,
                r.reviewed_user_id,
                u2.name AS reviewed_user_name,
                r.reviewed_book_id,
                b.title AS book_title,
                r.request_id,
                r.rating,
                r.book_rating,
                r.comment,
                r.book_comment,
                DATE_FORMAT(r.created_at, '%d %b %Y, %h:%i %p')
                    AS created_at
            FROM reviews r
            LEFT JOIN users u1
                ON r.reviewer_id = u1.user_id
            LEFT JOIN users u2
                ON r.reviewed_user_id = u2.user_id
            LEFT JOIN books b
                ON r.reviewed_book_id = b.book_id
            ORDER BY r.created_at DESC
            LIMIT 20
        """)
        reviews = cursor.fetchall()

        return jsonify({
            "total_users": total_users,
            "total_books": total_books,
            "total_exchanges": total_exchanges,
            "pending_deliveries": pending_deliveries,

            "users": users,
            "books": books,
            "exchanges": exchanges,
            "deliveries": deliveries,

            "total_reviews": review_stats["total_reviews"],
            "average_user_rating": float(
                review_stats["average_user_rating"] or 0
            ),
            "average_book_rating": float(
                review_stats["average_book_rating"] or 0
            ),
            "reviews": reviews

        }), 200

    except Exception as error:
        print("Admin dashboard data error:", error)
        return jsonify({
            "error": "Unable to load dashboard data."
        }), 500

    finally:
        if cursor:
            cursor.close()
        if connection and connection.is_connected():
            connection.close()

# =========================================
# RUN APPLICATION
# =========================================

if __name__ == "__main__":
    socketio.run(app, debug=True, use_reloader=False)
