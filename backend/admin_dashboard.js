
// =========================================
// BOOKLOOP ADMIN DASHBOARD JAVASCRIPT
// =========================================


// =========================================
// HELPER: CREATE STAR RATINGS
// =========================================

function createStars(rating) {
    const value = Number(rating);

    if (!Number.isFinite(value) || value < 1 || value > 5) {
        return "-";
    }

    return "★".repeat(value) + "☆".repeat(5 - value);
}


// =========================================
// LOAD DASHBOARD DATA
// =========================================

async function loadDashboardData() {

    try {

        const response = await fetch("/api/admin/dashboard-data");

        const data = await response.json();

        if (response.status === 401) {
            window.location.href = "/admin";
            return;
        }

        if (!response.ok) {
            throw new Error(data.error || "Unable to load dashboard data.");
        }


        // OVERVIEW STATISTICS

        document.getElementById("totalUsers").textContent =
            data.total_users ?? 0;

        document.getElementById("totalBooks").textContent =
            data.total_books ?? 0;

        document.getElementById("totalExchanges").textContent =
            data.total_exchanges ?? 0;

        document.getElementById("pendingDeliveries").textContent =
            data.pending_deliveries ?? 0;


        // USERS TABLE

        const usersTable = document.getElementById("usersTableBody");

        usersTable.innerHTML = "";

        if (!data.users || data.users.length === 0) {

            usersTable.innerHTML =
                '<tr><td colspan="4">No users found.</td></tr>';

        } else {

            data.users.forEach(user => {

                const row = document.createElement("tr");

                [
                    user.user_id,
                    user.name,
                    user.email,
                    user.role
                ].forEach(value => {

                    const cell = document.createElement("td");
                    cell.textContent = value ?? "-";
                    row.appendChild(cell);

                });

                usersTable.appendChild(row);

            });

        }


        // BOOKS TABLE

        const booksTable = document.getElementById("booksTableBody");

        booksTable.innerHTML = "";

        if (!data.books || data.books.length === 0) {

            booksTable.innerHTML =
                '<tr><td colspan="4">No books found.</td></tr>';

        } else {

            data.books.forEach(book => {

                const row = document.createElement("tr");

                [
                    book.book_id,
                    book.title,
                    book.owner,
                    book.status
                ].forEach(value => {

                    const cell = document.createElement("td");
                    cell.textContent = value ?? "-";
                    row.appendChild(cell);

                });

                booksTable.appendChild(row);

            });

        }


        // EXCHANGE REQUESTS TABLE

        const exchangesTable =
            document.getElementById("exchangesTableBody");

        exchangesTable.innerHTML = "";

        if (!data.exchanges || data.exchanges.length === 0) {

            exchangesTable.innerHTML =
                '<tr><td colspan="4">No exchange requests found.</td></tr>';

        } else {

            data.exchanges.forEach(exchange => {

                const row = document.createElement("tr");

                [
                    exchange.request_id,
                    exchange.requester,
                    exchange.book,
                    exchange.status
                ].forEach(value => {

                    const cell = document.createElement("td");
                    cell.textContent = value ?? "-";
                    row.appendChild(cell);

                });

                exchangesTable.appendChild(row);

            });

        }


        // DELIVERIES TABLE

        const deliveriesTable =
            document.getElementById("deliveriesTableBody");

        deliveriesTable.innerHTML = "";

        if (!data.deliveries || data.deliveries.length === 0) {

            deliveriesTable.innerHTML =
                '<tr><td colspan="3">No deliveries found.</td></tr>';

        } else {

            data.deliveries.forEach(delivery => {

                const row = document.createElement("tr");

                [
                    delivery.delivery_id,
                    delivery.delivery_status,
                    "Request #" + delivery.request_id
                ].forEach(value => {

                    const cell = document.createElement("td");
                    cell.textContent = value ?? "-";
                    row.appendChild(cell);

                });

                deliveriesTable.appendChild(row);

            });

        }


        // =====================================
        // REVIEWS STATISTICS
        // =====================================

        document.getElementById("totalReviews").textContent =
            data.total_reviews ?? 0;

        document.getElementById("averageUserRating").textContent =
            Number(data.average_user_rating ?? 0).toFixed(2) + " / 5";

        document.getElementById("averageBookRating").textContent =
            Number(data.average_book_rating ?? 0).toFixed(2) + " / 5";


        // =====================================
        // REVIEWS TABLE
        // =====================================

        const reviewsTable =
            document.getElementById("reviewsTableBody");

        reviewsTable.innerHTML = "";

        if (!data.reviews || data.reviews.length === 0) {

            reviewsTable.innerHTML =
                '<tr><td colspan="8">No reviews found.</td></tr>';

        } else {

            data.reviews.forEach(review => {

                const row = document.createElement("tr");

                const values = [
                    review.reviewer_name,
                    review.reviewed_user_name,
                    createStars(review.rating),
                    review.comment,
                    review.book_title,
                    createStars(review.book_rating),
                    review.book_comment,
                    review.created_at
                ];

                values.forEach((value, index) => {

                    const cell = document.createElement("td");

                    cell.textContent = value ?? "-";

                    if (index === 2 || index === 5) {
                        cell.classList.add("rating-stars");
                    }

                    row.appendChild(cell);

                });

                reviewsTable.appendChild(row);

            });

        }

    } catch (error) {

        console.error("Dashboard loading error:", error);

        alert("Unable to load dashboard data: " + error.message);

    }

}


// =========================================
// ADMIN LOGOUT
// =========================================

const adminLogoutBtn = document.getElementById("adminLogoutBtn");
const logoutModal = document.getElementById("logoutModal");
const cancelLogout = document.getElementById("cancelLogout");
const confirmLogout = document.getElementById("confirmLogout");

if (adminLogoutBtn) {
    adminLogoutBtn.addEventListener("click", function () {
        logoutModal.classList.add("show");
    });
}

if (cancelLogout) {
    cancelLogout.addEventListener("click", function () {
        logoutModal.classList.remove("show");
    });
}

if (confirmLogout) {
    confirmLogout.addEventListener("click", async function () {
        confirmLogout.disabled = true;

        try {
            const response = await fetch("/api/admin/logout", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-CSRF-Token":
                        sessionStorage.getItem("adminCsrfToken") || ""
                }
            });

            const data = await response.json();

            if (!response.ok) {
                alert(data.error || "Unable to logout.");
                return;
            }

            sessionStorage.removeItem("adminCsrfToken");
            sessionStorage.removeItem("adminUser");

            window.location.href = "/admin";

        } catch (error) {
            console.error("Admin logout error:", error);
            alert("Unable to connect to the server.");
        } finally {
            confirmLogout.disabled = false;
        }
    });
}
loadDashboardData();