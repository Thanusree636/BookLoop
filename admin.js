
// =========================================
// BOOKLOOP ADMIN LOGIN JAVASCRIPT
// =========================================


// ELEMENTS

const adminLoginForm = document.getElementById("adminLoginForm");

const adminEmail = document.getElementById("adminEmail");

const adminPassword = document.getElementById("adminPassword");

const togglePassword = document.getElementById("togglePassword");

const loginError = document.getElementById("loginError");

const adminLoginBtn = document.getElementById("adminLoginBtn");


// =========================================
// SHOW / HIDE PASSWORD
// =========================================

if (togglePassword) {

    togglePassword.addEventListener("click", function () {

        if (adminPassword.type === "password") {

            adminPassword.type = "text";

            togglePassword.textContent = "Hide";

            togglePassword.setAttribute("aria-label", "Hide password");

        } else {

            adminPassword.type = "password";

            togglePassword.textContent = "Show";

            togglePassword.setAttribute("aria-label", "Show password");

        }

    });

}


// =========================================
// ADMIN LOGIN FORM
// =========================================

if (adminLoginForm) {

    adminLoginForm.addEventListener("submit", async function (event) {

        event.preventDefault();

        loginError.textContent = "";

        const email = adminEmail.value.trim();

        const password = adminPassword.value;

        if (!email || !password) {

            loginError.textContent =
                "Please enter your email and password.";

            return;

        }

        adminLoginBtn.disabled = true;

        adminLoginBtn.textContent = "Signing in...";

        try {

            const response = await fetch("/api/admin/login", {

                method: "POST",

                headers: {
                    "Content-Type": "application/json"
                },

                body: JSON.stringify({
                    email: email,
                    password: password
                })

            });

            const data = await response.json();

            if (!response.ok) {

                loginError.textContent =
                    data.error || "Login failed. Please try again.";

                return;

            }

            // Save admin session information.

            sessionStorage.setItem(
                "adminCsrfToken",
                data.csrf_token
            );

            sessionStorage.setItem(
                "adminUser",
                JSON.stringify(data.admin)
            );

            // Redirect to the admin dashboard.

            window.location.href = "/admin/dashboard";

        } catch (error) {

            console.error("Admin login error:", error);

            loginError.textContent =
                "Unable to connect to the server. Please try again.";

        } finally {

            adminLoginBtn.disabled = false;

            adminLoginBtn.textContent = "Sign In";

        }

    });

}
