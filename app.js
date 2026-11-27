
// ==================================================
// BOOKLOOP FRONTEND JAVASCRIPT
// ==================================================

const addDialog = document.getElementById("addDialog");
const requestDialog = document.getElementById("requestDialog");
const loginDialog = document.getElementById("loginDialog");
const registerDialog = document.getElementById("registerDialog");
const toast = document.getElementById("toast");

const API_URL = "http://127.0.0.1:5000";

// ==========================================
// BOOKLOOP REAL-TIME CHAT CONNECTION
// ==========================================

const chatSocket = io(API_URL, {
  withCredentials: true
});
chatSocket.on("connect", () => {
  console.log("Socket.IO connected:", chatSocket.id);
});

chatSocket.on("connect_error", (error) => {
  console.error("Socket.IO connection error:", error);
});

chatSocket.on("disconnect", (reason) => {
  console.log("Socket.IO disconnected:", reason);
});


let activeRequestBook = "";
let activeRequestBookId = null;

let loggedInUser = null;
let csrfToken = null;

// ==========================================
// RESTORE BOOKLOOP LOGIN SESSION
// ==========================================

async function restoreSession() {

  try {

    const response = await fetch(`${API_URL}/api/session`, {
      method: "GET",
      credentials: "include"
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Unable to restore session.");
    }

    if (data.authenticated) {

      loggedInUser = data.user;
      csrfToken = data.csrf_token;

      localStorage.setItem(
        "bookloopUser",
        JSON.stringify(loggedInUser)
      );

    } else {

      loggedInUser = null;
      csrfToken = null;

      localStorage.removeItem("bookloopUser");

    }

  } catch (error) {

    console.error("Session restoration error:", error);

    loggedInUser = null;
    csrfToken = null;

  }

}

let savedBookKeys = [];

let sentRequests = [];
let receivedRequests = [];
let availableBooks = [];
let creditData = null;
let pendingCancelRequestId = null;

let userNotifications = [];
let unreadNotificationCount = 0;


// ==================================================
// BOOKLOOP NOTIFICATIONS
// ==================================================

const notificationBell = document.getElementById("notificationBell");
const notificationPanel = document.getElementById("notificationPanel");
const notificationCount = document.getElementById("notificationCount");
const notificationList = document.getElementById("notificationList");
const markAllReadBtn = document.getElementById("markAllReadBtn");


// Fetch notifications
async function fetchNotifications() {

  if (!loggedInUser || !loggedInUser.user_id) {
    return;
  }

  try {
    const response = await fetch(
  `${API_URL}/api/notifications/${loggedInUser.user_id}`,
  {
    method: "GET",
    credentials: "include"
  }
);
    if (!response.ok) {
      throw new Error("Unable to fetch notifications");
    }

    userNotifications = await response.json();

    renderNotifications();
    fetchUnreadNotificationCount();

  } catch (error) {
    console.error("Fetch notifications error:", error);
  }
}


// Fetch unread notification count
async function fetchUnreadNotificationCount() {

  if (!loggedInUser || !loggedInUser.user_id) {
    return;
  }

  try {
    const response = await fetch(
  `${API_URL}/api/notifications/unread-count/${loggedInUser.user_id}`,
  {
    method: "GET",
    credentials: "include"
  }
);

    const data = await response.json();

    unreadNotificationCount = data.unread_count || 0;

    notificationCount.textContent =
      unreadNotificationCount > 0 ? unreadNotificationCount : "";

    notificationCount.dataset.count = unreadNotificationCount;

  } catch (error) {
    console.error("Unread count error:", error);
  }
}


// Display notifications
function renderNotifications() {

  if (!notificationList) return;

  if (userNotifications.length === 0) {
    notificationList.innerHTML =
      '<p class="empty-state">No notifications yet.</p>';
    return;
  }

  notificationList.innerHTML = userNotifications.map(notification => `
    <div
      class="notification-item ${notification.is_read == 0 ? "unread" : ""}"
      data-notification-id="${notification.notification_id}"
    >
      <p>${escapeHTML(notification.message)}</p>
      <small>${new Date(notification.created_at).toLocaleString()}</small>
    </div>
  `).join("");

}


// Mark one notification as read
// Mark one notification as read
async function markNotificationRead(notificationId) {

  if (!loggedInUser || !csrfToken) {
    showToast("Please log in to update notifications.");
    return;
  }

  try {
    const response = await fetch(
      `${API_URL}/api/notifications/read/${notificationId}`,
      {
        method: "PUT",
        credentials: "include",
        headers: {
          "X-CSRF-Token": csrfToken
        }
      }
    );

    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.error || "Unable to mark notification as read.");
    }

    await fetchNotifications();

  } catch (error) {
    console.error("Mark notification read error:", error);
    showToast(error.message || "Could not update notification.");
  }
}

// Mark all notifications as read
// Mark all notifications as read
async function markAllNotificationsRead() {

  if (!loggedInUser || !loggedInUser.user_id || !csrfToken) {
    showToast("Please log in to update notifications.");
    return;
  }

  try {
    const response = await fetch(
      `${API_URL}/api/notifications/read-all/${loggedInUser.user_id}`,
      {
        method: "PUT",
        credentials: "include",
        headers: {
          "X-CSRF-Token": csrfToken
        }
      }
    );

    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.error || "Unable to mark notifications as read.");
    }

    await fetchNotifications();

    showToast("All notifications marked as read.");

  } catch (error) {
    console.error("Mark all notifications error:", error);
    showToast(error.message || "Could not update notifications.");
  }
}

// Open and close notification panel
if (notificationBell) {
  notificationBell.addEventListener("click", () => {

    notificationPanel.classList.toggle("show");

    if (notificationPanel.classList.contains("show")) {
      fetchNotifications();
    }

  });
}


// Mark a notification as read when clicked
if (notificationList) {
  notificationList.addEventListener("click", event => {

    const item = event.target.closest(".notification-item");

    if (item) {
      markNotificationRead(item.dataset.notificationId);
    }

  });
}


// Mark all as read button
if (markAllReadBtn) {
  markAllReadBtn.addEventListener("click", markAllNotificationsRead);
}


// Close panel when clicking outside
document.addEventListener("click", event => {

  if (
    notificationPanel &&
    notificationBell &&
    !event.target.closest("#notificationWrapper")
  ) {
    notificationPanel.classList.remove("show");
  }

});

// --------------------------------------------------
// GENERAL FUNCTIONS
// --------------------------------------------------

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("show");

  clearTimeout(showToast.timer);

  showToast.timer = setTimeout(() => {
    toast.classList.remove("show");
  }, 2800);
}

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  }[char]));
}


// ==========================================
// LOAD EXCHANGE BOOK VERIFICATION PHOTOS
// ==========================================
// Exchange camera and captured photo storage

let exchangeCameraStream = null;
let activeExchangeCameraVideo = null;
let exchangeCapturedPhotos = {};
let exchangeConfirmedPhotos = {};



async function loadExchangeBookPhotos(requestId) {

  const booksContainer = document.getElementById("exchangePhotoBooks");
  const statusElement = document.getElementById("exchangePhotoStatus");

  booksContainer.innerHTML =
    '<p class="form-note">Loading verification photos...</p>';

  statusElement.textContent = "";

  try {

    const response = await fetch(
      `${API_URL}/api/exchange-requests/${requestId}/photos`,
      {
        method: "GET",
        credentials: "include"
      }
    );

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Unable to load verification photos.");
    }

    booksContainer.innerHTML = "";

    if (!data.books || data.books.length === 0) {
      booksContainer.innerHTML =
        '<p class="form-note">No books require photo verification.</p>';
      return;
    }

    data.books.forEach(book => {

      const bookSection = document.createElement("div");
      bookSection.className = "exchange-photo-book";

      const bookId = Number(book.book_id);

      if (!exchangeCapturedPhotos[bookId]) {
        exchangeCapturedPhotos[bookId] = {};
      }

      const uploadedTypes = book.photos.map(
        photo => photo.photo_type
      );

      const photoTypes = ["Front", "Back", "Spine", "Inside"];

      const allPhotosUploaded =
        photoTypes.every(type => uploadedTypes.includes(type));

      const photoStatus = photoTypes.map(type => {

        const uploaded = uploadedTypes.includes(type);

        return `
          <div class="exchange-photo-status-card ${uploaded ? "is-uploaded" : "is-pending"}">

            <span class="exchange-photo-status-icon">
              ${uploaded ? "✓" : "○"}
            </span>

            <span class="exchange-photo-status-name">
              ${escapeHTML(type)}
            </span>

            <span class="exchange-photo-status-label">
              ${uploaded ? "Completed" : "Pending"}
            </span>

          </div>
        `;

      }).join("");

      bookSection.innerHTML = `
        <div class="exchange-book-card-heading">

          <div>
            <span class="exchange-book-card-eyebrow">
              ${book.book_label === "Requested Book" ? "BOOK YOU REQUESTED" : "BOOK YOU OFFERED"}
            </span>

            <h4>${escapeHTML(book.book_label)}</h4>
          </div>

          <span class="exchange-book-card-icon">
            <i class="fas fa-book-open"></i>
          </span>

        </div>

        <p class="form-note">
          ${book.uploaded_count} of 4 photos uploaded
        </p>

        <div class="exchange-photo-status-list">
          ${photoStatus}
        </div>

        <div class="exchange-photo-preview"></div>

        ${
          allPhotosUploaded
            ? `
              <div class="exchange-verification-complete">

                <div class="exchange-verification-success-icon">
                  ✓
                </div>

                <div class="exchange-verification-success-content">

                  <span class="exchange-verification-success-label">
                    VERIFICATION COMPLETE
                  </span>

                  <h4>All four photos are verified!</h4>

                  <p>
                    Your book photos have been successfully submitted.
                    They are securely saved and cannot be changed.
                  </p>

                  <div class="exchange-verification-lock">
                    <span>🔒</span>
                    <span>Photo uploads permanently locked</span>
                  </div>

                </div>

              </div>
            `
            : book.can_upload
              ? `
                <form
                  class="exchange-photo-upload-form"
                  data-book-id="${bookId}"
                  method="post"
                  action="javascript:void(0);"
                  onsubmit="return false;"
                >

                  <!-- FOUR-STEP CAMERA CAPTURE INDICATOR -->

                  <div class="exchange-capture-steps">

                    <div class="capture-step" data-step="Front">
                      <span>1</span>
                      <small>Front</small>
                    </div>
                

                    <div class="capture-step" data-step="Back">
                      <span>2</span>
                      <small>Back</small>
                    </div>

                    <div class="capture-step" data-step="Spine">
                      <span>3</span>
                      <small>Spine</small>
                    </div>

                    <div class="capture-step" data-step="Inside">
                      <span>4</span>
                      <small>Inside</small>
                    </div>

                  </div>

                  <!-- CAMERA PREVIEW -->

                  <video
                    class="exchange-camera-preview"
                    autoplay
                    playsinline
                    muted
                    style="
                      display:none;
                      width:100%;
                      max-width:400px;
                      border-radius:12px;
                    ">
                  </video>

                  <div class="exchange-camera-capture-buttons">

                    <button
                      type="button"
                      class="btn btn-primary"
                      data-camera-action="start">
                      Open Camera
                    </button>

                    ${photoTypes.map(type => `
                      <button
                        type="button"
                        class="btn btn-secondary"
                        data-camera-action="capture"
                        data-photo-type="${type}"
                        disabled>
                        Capture ${type}
                      </button>
                    `).join("")}

                  </div>

                  <div class="exchange-captured-preview"></div>

                  <p class="form-note" data-camera-status>
                    Open the camera to capture all four sides of your book.
                  </p>

                  <button
                    type="submit"
                    class="btn btn-primary"
                    disabled>
                    Upload Four Captured Photos
                  </button>

                </form>
              `
              : `
                <p class="form-note">
                  Only the book owner can capture these photos.
                </p>
              `
        }
      `;

      booksContainer.appendChild(bookSection);

      const previewContainer = bookSection.querySelector(
        ".exchange-photo-preview"
      );

      // DISPLAY PREVIOUSLY UPLOADED PHOTOS

      book.photos.forEach(photo => {

        const image = document.createElement("img");

        image.alt = `${photo.photo_type} book photo`;
        image.className = "exchange-verification-image";

        previewContainer.appendChild(image);

        fetch(`${API_URL}${photo.image_url}`, {
          method: "GET",
          credentials: "include"
        })
          .then(imageResponse => {

            if (!imageResponse.ok) {
              throw new Error("Unable to load image.");
            }

            return imageResponse.blob();

          })
          .then(blob => {
            image.src = URL.createObjectURL(blob);
          })
          .catch(error => {

            console.error("Photo preview error:", error);

            image.alt = `${photo.photo_type} photo unavailable`;

          });

      });

    });

  } catch (error) {

    console.error("Load exchange photos error:", error);

    booksContainer.innerHTML = "";

    statusElement.textContent = error.message;

  }

}


// ==========================================
// BOOKLOOP EXCHANGE CAMERA FUNCTIONS
// ==========================================

// Open the device camera

async function startExchangeCamera(form) {

  const video = form.querySelector(".exchange-camera-preview");
  const status = form.querySelector("[data-camera-status]");

  try {

    // Stop any previously active camera
    stopExchangeCamera();

    status.textContent = "Starting camera...";

    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: "environment" }
      },
      audio: false
    });

    // Ensure this form still exists
    if (!form.isConnected || !video.isConnected) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }

    exchangeCameraStream = stream;
    activeExchangeCameraVideo = video;

    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    video.style.display = "block";

    // Wait until the camera video is ready
    await new Promise((resolve, reject) => {

      if (video.readyState >= 1) {
        resolve();
        return;
      }

      video.onloadedmetadata = resolve;

      video.onerror = () => {
        reject(new Error("Camera video could not be loaded."));
      };

    });

    // Make sure the camera wasn't stopped during initialization
    if (
      exchangeCameraStream !== stream ||
      video.srcObject !== stream
    ) {
      return;
    }

    try {
  await video.play();
} catch (error) {
  if (error.name !== "AbortError") {
    throw error;
  }

  console.log("Camera playback was interrupted.");
  return;
}

    form.querySelectorAll('[data-camera-action="capture"]')
      .forEach(button => {
        button.disabled = false;
      });
    updateExchangeCaptureSteps(form);
    status.textContent =
      "Camera ready! Capture the four sides of your book.";

  } catch (error) {

    console.error("Camera startup error:", error);

    if (error.name === "AbortError") {
      status.textContent =
        "Camera startup was interrupted. Please click Open Camera again.";
    } else {
      status.textContent =
        "Unable to open camera. Please check camera permission.";
    }

  }

}


// Capture one book side



function updateExchangeCaptureSteps(form) {

  const bookId = Number(form.dataset.bookId);

  const confirmed = exchangeConfirmedPhotos[bookId] || {};

  const steps = form.querySelectorAll(".capture-step");

  const photoTypes = ["Front", "Back", "Spine", "Inside"];

  let activeAssigned = false;

  let completedCount = 0;

  steps.forEach(step => {

    const photoType = step.dataset.step;

    const isComplete = confirmed[photoType] === true;

    if (isComplete) {
      completedCount++;
    }

    step.classList.toggle("is-complete", isComplete);

    const isActive = !isComplete && !activeAssigned;

    step.classList.toggle("is-active", isActive);

    if (isActive) {
      activeAssigned = true;
    }

  });

  // UPDATE PROGRESS BAR

  const progressText = form.querySelector("[data-progress-text]");
  const progressFill = form.querySelector("[data-progress-fill]");

  const percentage = (completedCount / photoTypes.length) * 100;

  if (progressText) {
    progressText.textContent =
      `${completedCount} of 4 completed`;
  }

  if (progressFill) {
    progressFill.style.width = `${percentage}%`;
  }

}

function captureExchangeBookPhoto(form, photoType) {

  const video = form.querySelector(".exchange-camera-preview");
  const status = form.querySelector("[data-camera-status]");
  const bookId = Number(form.dataset.bookId);

  const photoTypes = ["Front", "Back", "Spine", "Inside"];

  if (!exchangeCameraStream || !video.videoWidth) {
    status.textContent = "Please open the camera first.";
    return;
  }

  if (!exchangeCapturedPhotos[bookId]) {
    exchangeCapturedPhotos[bookId] = {};
  }

  if (!exchangeConfirmedPhotos[bookId]) {
    exchangeConfirmedPhotos[bookId] = {};
  }

  if (exchangeConfirmedPhotos[bookId][photoType]) {
    status.textContent = `${photoType} is already confirmed.`;
    return;
  }

  const canvas = document.createElement("canvas");

  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;

  const context = canvas.getContext("2d");
  context.drawImage(video, 0, 0, canvas.width, canvas.height);

  canvas.toBlob(blob => {

    if (!blob) {
      status.textContent = "Unable to capture photo. Please try again.";
      return;
    }

    exchangeCapturedPhotos[bookId][photoType] = blob;

    const capturedPreview = form.querySelector(
      ".exchange-captured-preview"
    );

    let preview = capturedPreview.querySelector(
      `[data-preview-type="${photoType}"]`
    );

    if (!preview) {
      preview = document.createElement("div");
      preview.dataset.previewType = photoType;
      capturedPreview.appendChild(preview);
    }

    // Create photo preview
    const imageUrl = URL.createObjectURL(blob);

    preview.innerHTML = `
      <div style="margin:12px 0;padding:12px;border:1px solid #E8DFD1;border-radius:12px;">

        <p class="form-note">
          <strong>${escapeHTML(photoType)} photo preview</strong>
        </p>

        <img
          src="${imageUrl}"
          alt="${escapeHTML(photoType)} book photo"
          style="width:150px;border-radius:10px;margin:8px 0;"
        >

        <p class="form-note">
          Is this photo clear and correct?
        </p>

        <button
          type="button"
          class="btn btn-outline"
          data-photo-action="retake"
        >
          Retake
        </button>

        <button
          type="button"
          class="btn btn-primary"
          data-photo-action="confirm"
        >
          Confirm Photo
        </button>

      </div>
    `;

    const captureButtons = form.querySelectorAll(
      '[data-camera-action="capture"]'
    );

    // Hide all capture buttons until this photo is confirmed
    captureButtons.forEach(button => {
      button.style.display = "none";
      button.disabled = true;
    });

    const uploadButton = form.querySelector(
      'button[type="submit"]'
    );

    uploadButton.disabled = true;

    const confirmButton = preview.querySelector(
      '[data-photo-action="confirm"]'
    );

    const retakeButton = preview.querySelector(
      '[data-photo-action="retake"]'
    );

    // CONFIRM PHOTO
confirmButton.addEventListener("click", () => {

  exchangeConfirmedPhotos[bookId][photoType] = true;
  updateExchangeCaptureSteps(form);
  // Hide Retake and Confirm Photo buttons permanently
  confirmButton.style.display = "none";
  retakeButton.style.display = "none";

      preview.querySelector(".form-note").textContent =
        `${photoType} photo confirmed ✓`;

      const currentIndex = photoTypes.indexOf(photoType);
      const nextType = photoTypes[currentIndex + 1];

      if (nextType) {

        const nextButton = form.querySelector(
          `[data-photo-type="${nextType}"]`
        );

        if (nextButton) {
          nextButton.style.display = "inline-flex";
          nextButton.disabled = false;
        }

        status.textContent =
          `${photoType} confirmed! Now capture ${nextType}.`;

      } else {

        const allConfirmed = photoTypes.every(
          type => exchangeConfirmedPhotos[bookId][type] === true
        );

        if (allConfirmed) {
          uploadButton.disabled = false;

          status.textContent =
            "All four photos confirmed! You can now upload them.";
        }

      }

    });

    // RETAKE PHOTO
    
retakeButton.addEventListener("click", () => {

  URL.revokeObjectURL(imageUrl);

  delete exchangeCapturedPhotos[bookId][photoType];

  delete exchangeConfirmedPhotos[bookId][photoType];

  // Update the four-step indicator
  updateExchangeCaptureSteps(form);

  preview.remove();

  const currentButton = form.querySelector(
    `[data-photo-type="${photoType}"]`
  );

  if (currentButton) {
    currentButton.style.display = "inline-flex";
    currentButton.disabled = false;
  }

  uploadButton.disabled = true;

  status.textContent =
    `Retake the ${photoType} photo.`;

});

status.textContent =
  `${photoType} captured. Please review and confirm or retake it.`;

}, "image/jpeg", 0.90);

}

// Stop camera
function stopExchangeCamera() {

  if (exchangeCameraStream) {

    exchangeCameraStream.getTracks().forEach(track => {
      track.stop();
    });

    exchangeCameraStream = null;

  }

  if (activeExchangeCameraVideo) {

    activeExchangeCameraVideo.srcObject = null;
    activeExchangeCameraVideo.style.display = "none";

    activeExchangeCameraVideo = null;

  }

}

// Stop camera whenever the exchange chat closes
document.getElementById("exchangeChatDialog")
  .addEventListener("close", () => {

    stopExchangeCamera();

    activeExchangeCameraVideo = null;

  });



// Handle camera buttons
document.addEventListener("click", event => {

  const button = event.target.closest("[data-camera-action]");

  if (!button) return;

  const form = button.closest(".exchange-photo-upload-form");

  if (!form) return;

  const action = button.dataset.cameraAction;

  if (action === "start") {

    startExchangeCamera(form);

  }

  if (action === "capture") {

    captureExchangeBookPhoto(
      form,
      button.dataset.photoType
    );

  }

});

// ==========================================
// UPLOAD FOUR CAMERA-CAPTURED BOOK PHOTOS
// ==========================================

document.addEventListener("submit", async event => {
  console.log("SUBMIT EVENT DETECTED:", event.target);
  const form = event.target.closest(".exchange-photo-upload-form");

  if (!form) return;

  event.preventDefault();
  

if (!form) return;

event.preventDefault();
  console.log("BOOK PHOTO UPLOAD BUTTON CLICKED");
  console.log("ACTIVE REQUEST:", activeExchangeChatId);
  console.log("CAPTURED PHOTOS:", exchangeCapturedPhotos);

  const requestId = activeExchangeChatId;
  const bookId = Number(form.dataset.bookId);

  const submitButton = form.querySelector('button[type="submit"]');
  const statusElement = form.querySelector("[data-camera-status]");

  if (!requestId || !bookId) {
    statusElement.textContent = "Exchange details are missing.";
    return;
  }

  if (!csrfToken) {
    statusElement.textContent =
      "Security token is unavailable. Please log in again.";
    return;
  }

  const capturedPhotos = exchangeCapturedPhotos[bookId];
  const confirmedPhotos = exchangeConfirmedPhotos[bookId];
  console.log("BOOK ID:", bookId);
  console.log("CAPTURED PHOTO TYPES:", Object.keys(capturedPhotos || {}));
  console.log("REQUEST ID:", requestId);

  const photoFields = {
    Front: "photo_front",
    Back: "photo_back",
    Spine: "photo_spine",
    Inside: "photo_inside"
  };

  const requiredTypes = Object.keys(photoFields);

  const missingPhotos = requiredTypes.filter(
  type =>
    !capturedPhotos ||
    !capturedPhotos[type] ||
    !confirmedPhotos ||
    confirmedPhotos[type] !== true
);

  if (missingPhotos.length > 0) {
    statusElement.textContent =
      "Please capture all four sides: " + missingPhotos.join(", ");
    return;
  }

  const formData = new FormData();

  formData.append("book_id", bookId);

  requiredTypes.forEach(type => {
    formData.append(
      photoFields[type],
      capturedPhotos[type],
      `${type.toLowerCase()}.jpg`
    );
  });

  submitButton.disabled = true;
  submitButton.textContent = "Uploading...";
  statusElement.textContent = "Uploading captured photos...";

  try {

    console.log("SENDING PHOTO UPLOAD REQUEST:", requestId, bookId);

    const response = await fetch(
      `${API_URL}/api/exchange-requests/${requestId}/photos`,
      {
        method: "POST",
        credentials: "include",
        headers: {
          "X-CSRF-Token": csrfToken
        },
        body: formData
      }
    );

    const data = await response.json();
    console.log("UPLOAD RESPONSE:", response.status, data);
console.log("CURRENT PAGE BEFORE RELOAD:", window.location.hash);

    if (!response.ok) {
      throw new Error(data.error || "Photo upload failed.");
    }

    // Clear captured photos for this book
    delete exchangeCapturedPhotos[bookId];
    delete exchangeConfirmedPhotos[bookId];
    // Stop the camera
    stopExchangeCamera();

    // Reload saved verification photos
    await loadExchangeBookPhotos(requestId);
    console.log("CURRENT PAGE AFTER PHOTO RELOAD:", window.location.hash);
    document.getElementById("exchangePhotoStatus").textContent =
      "All four camera-captured photos uploaded successfully!";

  } catch (error) {

    console.error("Exchange photo upload error:", error);
    statusElement.textContent = error.message;

  } finally {

    if (submitButton.isConnected) {
      submitButton.disabled = false;
      submitButton.textContent = "Upload Four Captured Photos";
    }

  }

});


// ==========================================
// OPEN EXCHANGE CHAT
// ==========================================


let activeExchangeChatId = null;
let exchangeChatLocked = false;

async function openExchangeChat(requestId) {

  activeExchangeChatId = Number(requestId);
  console.log("OPENING EXCHANGE CHAT:", activeExchangeChatId);

  const dialog = document.getElementById("exchangeChatDialog");
  const messagesContainer = document.getElementById("exchangeChatMessages");
  const errorElement = document.getElementById("exchangeChatError");
  const chatInput = document.getElementById("exchangeChatInput");
  const chatForm = document.getElementById("exchangeChatForm");

  const sendButton = chatForm.querySelector('button[type="submit"]');

  errorElement.textContent = "";
  messagesContainer.innerHTML =
    '<p class="form-note">Loading messages...</p>';

  if (!dialog.open) {
    dialog.showModal();
  }

  try {

    const response = await fetch(
      `${API_URL}/api/exchange-requests/${activeExchangeChatId}/messages`,
      {
        method: "GET",
        credentials: "include"
      }
    );

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Unable to load messages.");
    }

    // Read chat lock status from backend
    exchangeChatLocked = Boolean(data.chat_locked);

    // Enable or disable message input
    chatInput.disabled = exchangeChatLocked;
    sendButton.disabled = exchangeChatLocked;

    if (exchangeChatLocked) {

      chatInput.placeholder = "This chat is locked.";
      errorElement.textContent =
        "This exchange is complete. You can view previous messages, but cannot send new messages.";

    } else {

      chatInput.placeholder = "Type your message...";

    }

    // Display previous messages
    messagesContainer.innerHTML = "";

    if (data.messages.length === 0) {

      messagesContainer.innerHTML =
        '<p class="form-note">No messages yet. Start the conversation!</p>';

    } else {

      data.messages.forEach(message => {
        renderExchangeChatMessage(message);
      });

    }

    messagesContainer.scrollTop = messagesContainer.scrollHeight;
    // Load book verification photos
    await loadExchangeBookPhotos(activeExchangeChatId);
    // Join chat only when it is unlocked
    if (!exchangeChatLocked) {

      chatSocket.emit("join_exchange_chat", {
        request_id: activeExchangeChatId
      });

    }

  } catch (error) {

    console.error("Open exchange chat error:", error);
    errorElement.textContent = error.message;

  }
}

// ==========================================
// RENDER EXCHANGE CHAT MESSAGE
// ==========================================


function renderExchangeChatMessage(message) {

  const messagesContainer = document.getElementById(
    "exchangeChatMessages"
  );

  const currentUserId = Number(loggedInUser?.user_id);
  const senderId = Number(message.sender_id);

  // Check whether the message belongs to the logged-in user
  const isOwnMessage = senderId === currentUserId;

  // Debugging: identify message sender
  console.log(
    "Chat sender check:",
    "Current User ID =", currentUserId,
    "| Sender ID =", senderId,
    "| Own Message =", isOwnMessage
  );

  const messageElement = document.createElement("div");

  // Apply different classes based on message sender
  messageElement.className = isOwnMessage
    ? "chat-message own-message"
    : "chat-message received-message";
  console.log(
  "Message alignment:",
  messageElement.className,
  "| Justify:",
  getComputedStyle(messageElement).justifyContent
);
  messageElement.style.display = "flex";
messageElement.style.width = "100%";
messageElement.style.justifyContent = isOwnMessage
  ? "flex-end"
  : "flex-start";
  const messageTime = message.created_at
    ? new Date(message.created_at).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit"
      })
    : "";

  messageElement.innerHTML = `
    <div class="chat-message-content">
      <p>${escapeHTML(message.message_text)}</p>
      <span class="chat-message-time">${escapeHTML(messageTime)}</span>
    </div>
  `;

  messagesContainer.appendChild(messageElement);

  messagesContainer.scrollTop = messagesContainer.scrollHeight;
}


// ==========================================
// RECEIVE NEW EXCHANGE MESSAGES
// ==========================================

chatSocket.on("new_exchange_message", (message) => {

  if (
    Number(message.request_id) !== Number(activeExchangeChatId)
  ) {
    return;
  }

  const messagesContainer = document.getElementById(
    "exchangeChatMessages"
  );

  // Remove the empty-chat message if present
  const emptyMessage = messagesContainer.querySelector(".form-note");

  if (emptyMessage) {
    messagesContainer.innerHTML = "";
  }

  renderExchangeChatMessage(message);
});


// ==========================================
// SEND EXCHANGE CHAT MESSAGE
// ==========================================

document.getElementById("exchangeChatForm")
  .addEventListener("submit", event => {

    event.preventDefault();

    const input = document.getElementById("exchangeChatInput");
    const errorElement = document.getElementById("exchangeChatError");

    const messageText = input.value.trim();

    if (!messageText) {
      return;
    }
    if (exchangeChatLocked) {
  errorElement.textContent =
    "This chat is locked. You can only view previous messages.";
  return;
}

    if (!activeExchangeChatId) {
      errorElement.textContent = "Please open an exchange chat first.";
      return;
    }

    if (!chatSocket.connected) {
      errorElement.textContent = "Chat connection unavailable. Please try again.";
      return;
    }

    chatSocket.emit("send_exchange_message", {
      request_id: activeExchangeChatId,
      message_text: messageText
    });

    input.value = "";
    errorElement.textContent = "";
  });

function openAddDialog() {
  if (!loggedInUser) {
    showToast("Please log in before sharing a book.");
    loginDialog.showModal();
    return;
  }

  addDialog.showModal();
}

function closeDialogs() {
  document.querySelectorAll("dialog").forEach(dialog => {
    if (dialog.open) dialog.close();
  });
}

// --------------------------------------------------
// HEADER AND NAVIGATION
// --------------------------------------------------

[
  "headerAddBtn",
  "heroAddBtn",
  "communityAddBtn",
  "dashAddBtn",
  "myShelfAddBtn"
].forEach(id => {
  const button = document.getElementById(id);

  if (button) {
    button.addEventListener("click", openAddDialog);
  }
});

document.getElementById("loginBtn").addEventListener("click", () => {
  loginDialog.showModal();
});

document.getElementById("logoutBtn").addEventListener("click", async () => {

  try {
    const response = await fetch(`${API_URL}/api/logout`, {
      method: "POST",
      credentials: "include",
      headers: {
        "X-CSRF-Token": csrfToken
      }
    });

    const result = await response.json();

    if (!response.ok) {
      showToast(result.error || "Logout failed.");
      return;
    }

    loggedInUser = null;
    csrfToken = null;
    creditData = null;
    savedBookKeys = [];

    localStorage.removeItem("bookloopUser");

    sentRequests = [];
    receivedRequests = [];

    updateAuthUI();
    updateSavedCount();
    syncWishlistHeartButtons();
    renderWishlist();

    await loadBooks();
    await loadCredits();

    showToast("You have logged out successfully.");

  } catch (error) {
    console.error("Logout error:", error);
    showToast("Unable to connect to the server. Please try again.");
  }
});

document.getElementById("showRegisterBtn").addEventListener("click", () => {
  loginDialog.close();
  registerDialog.showModal();
});

document.getElementById("showLoginBtn").addEventListener("click", () => {
  registerDialog.close();
  loginDialog.showModal();
});

document.querySelectorAll("[data-close]").forEach(button => {
  button.addEventListener("click", () => {
    button.closest("dialog").close();
  });
});

document.getElementById("menuToggle").addEventListener("click", () => {
  document.getElementById("navLinks").classList.toggle("open");
});

document.querySelectorAll(".nav-links a").forEach(link => {
  link.addEventListener("click", () => {
    document.getElementById("navLinks").classList.remove("open");
  });
});

// --------------------------------------------------
// AUTHENTICATION UI
// --------------------------------------------------

function updateAuthUI() {
  const loginButton = document.getElementById("loginBtn");
  const logoutButton = document.getElementById("logoutBtn");

  const shelfUserName = document.getElementById("shelfUserName");
  const shelfWelcome = document.getElementById("shelfWelcome");
  const shelfAvatar = document.getElementById("shelfAvatar");

  if (loggedInUser) {
    loginButton.textContent = loggedInUser.name;
    logoutButton.hidden = false;

    shelfUserName.textContent = loggedInUser.name;
    shelfWelcome.textContent = loggedInUser.city || "Welcome to BookLoop";
    shelfAvatar.textContent =
      (loggedInUser.name || "R").charAt(0).toUpperCase();
  } else {
    loginButton.textContent = "Log in";
    logoutButton.hidden = true;

    shelfUserName.textContent = "Reader's shelf";
    shelfWelcome.textContent = "Welcome to BookLoop";
    shelfAvatar.textContent = "R";
  }
}

// --------------------------------------------------
// LOGIN
// --------------------------------------------------


document.getElementById("loginForm").addEventListener("submit", async event => {
  event.preventDefault();

  const form = event.currentTarget;
  const formData = new FormData(form);

  const body = {
    email: formData.get("email").trim(),
    password: formData.get("password")
  };

  const errorElement = document.getElementById("loginError");
  errorElement.textContent = "";

  try {
    const response = await fetch(`${API_URL}/api/login`, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    });

    const result = await response.json();
    console.log("LOGIN RESPONSE:", result);
    if (!response.ok) {
      errorElement.textContent = result.error || "Login failed.";
      return;
    }

    // ADMIN ROLE: Redirect to Admin Dashboard
    if (result.role === "admin" || result.user?.role === "admin") {

      sessionStorage.setItem(
        "adminCsrfToken",
        result.csrf_token
      );

      sessionStorage.setItem(
        "adminUser",
        JSON.stringify(result.user)
      );

      window.location.href = `${API_URL}/admin/dashboard`;
      return;
    }

    // NORMAL USER LOGIN: Keep existing functionality
    loggedInUser = result.user;
    csrfToken = result.csrf_token;

    localStorage.setItem(
      "bookloopUser",
      JSON.stringify(loggedInUser)
    );

    loadWishlistForCurrentUser();

    loginDialog.close();
    form.reset();

    updateAuthUI();

    showToast("Welcome back, " + loggedInUser.name + "!");

    await loadBooks();
    await loadCredits();
    await fetchNotifications();

  } catch (error) {
    console.error("Login error:", error);

    errorElement.textContent =
      "Unable to connect to the server. Please try again.";
  }
});

// --------------------------------------------------
// REGISTRATION
// --------------------------------------------------


// =====================================================
// BOOKLOOP EMAIL OTP REGISTRATION
// =====================================================

let pendingVerificationEmail = "";

const verifyEmailDialog = document.getElementById("verifyEmailDialog");
const verifyEmailForm = document.getElementById("verifyEmailForm");

// STEP 1: REGISTER USER AND SEND EMAIL OTP

document.getElementById("registerForm").addEventListener("submit", async event => {

  event.preventDefault();

  const form = event.currentTarget;
  const formData = new FormData(form);

  const body = {
    name: formData.get("name").trim(),
    email: formData.get("email").trim(),
    password: formData.get("password"),
    phone: formData.get("phone").trim(),
    city: formData.get("city").trim()
  };

  const errorElement = document.getElementById("registerError");
  errorElement.textContent = "";

  try {

    const response = await fetch(`${API_URL}/api/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    });

    const result = await response.json();

    if (!response.ok) {
      errorElement.textContent = result.error || "Registration failed.";
      return;
    }

    pendingVerificationEmail = result.email;

    document.getElementById("verificationEmail").textContent =
      pendingVerificationEmail;

    verifyEmailForm.reset();

    registerDialog.close();
    verifyEmailDialog.showModal();

    showToast("OTP sent to your email. Please verify your account.");

  } catch (error) {

    console.error("Registration error:", error);

    errorElement.textContent =
      "Unable to connect to the server. Please try again.";

  }

});


// STEP 2: VERIFY EMAIL OTP

verifyEmailForm.addEventListener("submit", async event => {

  event.preventDefault();

  const otp = new FormData(verifyEmailForm).get("otp").trim();

  const errorElement = document.getElementById("verifyEmailError");
  errorElement.textContent = "";

  try {

    const response = await fetch(`${API_URL}/api/verify-email-otp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        email: pendingVerificationEmail,
        otp: otp
      })
    });

    const result = await response.json();

    if (!response.ok) {
      errorElement.textContent =
        result.error || "OTP verification failed.";
      return;
    }

    verifyEmailDialog.close();
    verifyEmailForm.reset();

    document.getElementById("loginForm").elements.email.value =
      pendingVerificationEmail;

    pendingVerificationEmail = "";

    loginDialog.showModal();

    showToast("Email verified! Your BookLoop account is ready.");

  } catch (error) {

    console.error("Email verification error:", error);

    errorElement.textContent =
      "Unable to connect to the server. Please try again.";

  }

});

// --------------------------------------------------
// MY SHELF TAB NAVIGATION
// --------------------------------------------------

const shelfLinks = document.querySelectorAll("[data-shelf-tab]");

shelfLinks.forEach(link => {
  link.addEventListener("click", event => {
    event.preventDefault();
    openShelfTab(link.dataset.shelfTab);
  });
});


function openShelfTab(tabName) {
  shelfLinks.forEach(link => {
    link.classList.toggle(
      "active",
      link.dataset.shelfTab === tabName
    );
  });

  document.querySelectorAll(".shelf-content").forEach(section => {
    section.classList.remove("active");
  });

  const selectedSection = document.getElementById(`shelf-${tabName}`);

  if (selectedSection) {
    selectedSection.classList.add("active");
  }

  if (tabName === "wishlist") {
    renderWishlist();
  }

  if (tabName === "requests") {
    loadExchangeRequests();
  }

  if (tabName === "overview") {
    loadCredits();
  }

  if (tabName === "addresses") {
    loadAddresses();
  }

  if (tabName === "deliveries") {
    loadDeliveries();
  }
}

// ==================================================
// BOOKLOOP SAVED DELIVERY ADDRESSES
// ==================================================

const addressDialog = document.getElementById("addressDialog");
const addressForm = document.getElementById("addressForm");
const addressList = document.getElementById("addressList");
const addAddressBtn = document.getElementById("addAddressBtn");
const closeAddressDialog = document.getElementById("closeAddressDialog");

const deleteAddressDialog = document.getElementById("deleteAddressDialog");
const closeDeleteAddressDialog = document.getElementById("closeDeleteAddressDialog");
const cancelDeleteAddressBtn = document.getElementById("cancelDeleteAddressBtn");
const confirmDeleteAddressBtn = document.getElementById("confirmDeleteAddressBtn");

let editingAddressId = null;
let pendingDeleteAddressId = null;


// LOAD SAVED ADDRESSES
async function loadAddresses() {

  if (!loggedInUser) {
    addressList.innerHTML = `
      <p class="empty-state">Please log in to view your saved addresses.</p>
    `;
    return;
  }

  try {
    const response = await fetch(`${API_URL}/api/addresses`, {
      method: "GET",
      credentials: "include"
    });

    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.error || "Unable to load addresses.");
    }

    const addresses = result.addresses || [];

    if (addresses.length === 0) {
      addressList.innerHTML = `
        <div class="empty-state">
          <p>You haven't saved any delivery addresses yet.</p>
          <p>Add an address to make your book exchanges easier.</p>
        </div>
      `;
      return;
    }

    addressList.innerHTML = addresses.map(address => `
      <div class="address-card">
        <div class="address-card-header">
          <strong>${escapeHTML(address.full_name)}</strong>

          ${address.is_default ? `
            <span class="default-address-label">Default</span>
          ` : ""}
        </div>

        <p>${escapeHTML(address.phone)}</p>

        <p>
          ${escapeHTML(address.address_line1)}
          ${address.address_line2 ? ", " + escapeHTML(address.address_line2) : ""}
        </p>

        <p>
          ${escapeHTML(address.city)},
          ${escapeHTML(address.state)} -
          ${escapeHTML(address.postal_code)}
        </p>

        ${address.landmark ? `
          <p>Landmark: ${escapeHTML(address.landmark)}</p>
        ` : ""}

        <div class="address-card-actions">
          <button
            class="btn btn-outline edit-address-btn"
            data-address-id="${Number(address.address_id)}"
            type="button">
            Edit Address
          </button>

          <button
            class="btn btn-outline delete-address-btn"
            data-address-id="${Number(address.address_id)}"
            type="button">
            Delete Address
          </button>
        </div>
      </div>
    `).join("");

  } catch (error) {
    console.error("Load addresses error:", error);

    addressList.innerHTML = `
      <p class="empty-state">Unable to load addresses. Please try again.</p>
    `;
  }
}


// OPEN ADD ADDRESS DIALOG
addAddressBtn.addEventListener("click", () => {

  if (!loggedInUser) {
    showToast("Please log in to add a delivery address.");
    loginDialog.showModal();
    return;
  }

  editingAddressId = null;
  addressForm.reset();

  addressDialog.querySelector(".modal-heading h2").textContent = "Add Address";
  document.getElementById("saveAddressBtn").textContent = "Save Address";

  addressDialog.showModal();
});


// CLOSE ADDRESS DIALOG
closeAddressDialog.addEventListener("click", () => {
  addressDialog.close();
  editingAddressId = null;
});


// EDIT ADDRESS
addressList.addEventListener("click", async (event) => {

  const editButton = event.target.closest(".edit-address-btn");

  if (!editButton) return;

  const addressId = Number(editButton.dataset.addressId);

  try {
    const response = await fetch(`${API_URL}/api/addresses`, {
      credentials: "include"
    });

    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.error || "Unable to load address details.");
    }

    const address = (result.addresses || []).find(
      item => Number(item.address_id) === addressId
    );

    if (!address) {
      throw new Error("Address not found.");
    }

    editingAddressId = addressId;

    addressForm.elements.full_name.value = address.full_name || "";
    addressForm.elements.phone.value = address.phone || "";
    addressForm.elements.address_line1.value = address.address_line1 || "";
    addressForm.elements.address_line2.value = address.address_line2 || "";
    addressForm.elements.city.value = address.city || "";
    addressForm.elements.state.value = address.state || "";
    addressForm.elements.postal_code.value = address.postal_code || "";
    addressForm.elements.landmark.value = address.landmark || "";
    addressForm.elements.is_default.checked = Boolean(address.is_default);

    addressDialog.querySelector(".modal-heading h2").textContent = "Edit Address";
    document.getElementById("saveAddressBtn").textContent = "Update Address";

    addressDialog.showModal();

  } catch (error) {
    console.error("Edit address error:", error);
    showToast(error.message || "Unable to open address.");
  }
});


// SAVE OR UPDATE ADDRESS
addressForm.addEventListener("submit", async (event) => {

  event.preventDefault();

  if (!loggedInUser || !csrfToken) {
    showToast("Please log in again to save your address.");
    return;
  }

  const formData = new FormData(addressForm);

  const addressData = {
    full_name: formData.get("full_name").trim(),
    phone: formData.get("phone").trim(),
    address_line1: formData.get("address_line1").trim(),
    address_line2: formData.get("address_line2").trim(),
    city: formData.get("city").trim(),
    state: formData.get("state").trim(),
    postal_code: formData.get("postal_code").trim(),
    landmark: formData.get("landmark").trim(),
    is_default: formData.get("is_default") === "1"
  };

  const saveButton = document.getElementById("saveAddressBtn");
  const isEditing = editingAddressId !== null;

  saveButton.disabled = true;
  saveButton.textContent = isEditing ? "Updating..." : "Saving...";

  try {
    const url = isEditing
      ? `${API_URL}/api/addresses/${editingAddressId}`
      : `${API_URL}/api/addresses`;

    const response = await fetch(url, {
      method: isEditing ? "PUT" : "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken
      },
      body: JSON.stringify(addressData)
    });

    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.error || "Unable to save address.");
    }

    addressDialog.close();
    addressForm.reset();
    editingAddressId = null;

    showToast(
      isEditing
        ? "Delivery address updated successfully!"
        : "Delivery address saved successfully!"
    );

    await loadAddresses();

  } catch (error) {
    console.error("Save address error:", error);
    showToast(error.message || "Unable to save address.");

  } finally {
    saveButton.disabled = false;
    saveButton.textContent = editingAddressId !== null
      ? "Update Address"
      : "Save Address";
  }
});


// OPEN CUSTOM DELETE CONFIRMATION
addressList.addEventListener("click", (event) => {

  const deleteButton = event.target.closest(".delete-address-btn");

  if (!deleteButton) return;

  pendingDeleteAddressId = Number(deleteButton.dataset.addressId);

  deleteAddressDialog.showModal();
});


// CLOSE DELETE CONFIRMATION
function closeDeleteAddressConfirmation() {
  deleteAddressDialog.close();
  pendingDeleteAddressId = null;
}

closeDeleteAddressDialog.addEventListener(
  "click",
  closeDeleteAddressConfirmation
);

cancelDeleteAddressBtn.addEventListener(
  "click",
  closeDeleteAddressConfirmation
);


// CONFIRM DELETE ADDRESS
confirmDeleteAddressBtn.addEventListener("click", async () => {

  if (!pendingDeleteAddressId) return;

  if (!csrfToken) {
    showToast("Please log in again.");
    return;
  }

  const addressId = pendingDeleteAddressId;

  confirmDeleteAddressBtn.disabled = true;
  confirmDeleteAddressBtn.textContent = "Deleting...";

  try {
    const response = await fetch(
      `${API_URL}/api/addresses/${addressId}`,
      {
        method: "DELETE",
        credentials: "include",
        headers: {
          "X-CSRF-Token": csrfToken
        }
      }
    );

    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.error || "Unable to delete address.");
    }

    closeDeleteAddressConfirmation();

    showToast("Address deleted successfully!");

    await loadAddresses();

  } catch (error) {
    console.error("Delete address error:", error);
    showToast(error.message || "Unable to delete address.");

  } finally {
    confirmDeleteAddressBtn.disabled = false;
    confirmDeleteAddressBtn.textContent = "Delete Address";
  }
});


// --------------------------------------------------
// EXCHANGE DELIVERY ADDRESS SELECTION
// --------------------------------------------------

let activeDeliveryRequestId = null;

const selectDeliveryAddressDialog =
  document.getElementById("selectDeliveryAddressDialog");

const selectDeliveryAddressForm =
  document.getElementById("selectDeliveryAddressForm");

const deliveryAddressSelect =
  document.getElementById("deliveryAddressSelect");

const closeSelectDeliveryAddressDialog =
  document.getElementById("closeSelectDeliveryAddressDialog");

const confirmDeliveryAddressBtn =
  document.getElementById("confirmDeliveryAddressBtn");


// OPEN ADDRESS SELECTION POPUP
async function openDeliveryAddressDialog(requestId) {

  if (!loggedInUser) {
    showToast("Please log in first.");
    loginDialog.showModal();
    return;
  }

  try {
    const response = await fetch(`${API_URL}/api/addresses`, {
      method: "GET",
      credentials: "include"
    });

    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.error || "Unable to load addresses.");
    }

    const addresses = result.addresses || [];

    if (addresses.length === 0) {
      showToast("Please add a delivery address first.");
      openShelfTab("addresses");
      return;
    }

    deliveryAddressSelect.innerHTML =
      '<option value="">Choose a saved address</option>';

    addresses.forEach(address => {

      const option = document.createElement("option");

      option.value = address.address_id;

      option.textContent =
        `${address.full_name} - ${address.address_line1}, ${address.city}, ${address.postal_code}` +
        (address.is_default ? " (Default)" : "");

      deliveryAddressSelect.appendChild(option);
    });

    activeDeliveryRequestId = Number(requestId);

    selectDeliveryAddressForm.reset();

    selectDeliveryAddressDialog.showModal();

  } catch (error) {
    console.error("Delivery address loading error:", error);
    showToast(error.message || "Unable to load delivery addresses.");
  }
}


// CLOSE ADDRESS SELECTION POPUP
closeSelectDeliveryAddressDialog.addEventListener("click", () => {
  selectDeliveryAddressDialog.close();
  activeDeliveryRequestId = null;
});


// SUBMIT SELECTED DELIVERY ADDRESS
selectDeliveryAddressForm.addEventListener("submit", async event => {

  event.preventDefault();

  if (!activeDeliveryRequestId || !loggedInUser || !csrfToken) {
    showToast("Please log in again.");
    return;
  }

  const addressId = Number(deliveryAddressSelect.value);

  if (!addressId) {
    showToast("Please select a delivery address.");
    return;
  }

  confirmDeliveryAddressBtn.disabled = true;
  confirmDeliveryAddressBtn.textContent = "Submitting...";

  try {
    const response = await fetch(
      `${API_URL}/api/exchange-requests/${activeDeliveryRequestId}/deliveries/prepare`,
      {
        method: "POST",
        credentials: "include",

        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrfToken
        },

        body: JSON.stringify({
          address_id: addressId
        })
      }
    );

    const result = await response.json();

    if (!response.ok) {
      throw new Error(
        result.error || "Unable to submit delivery address."
      );
    }

    selectDeliveryAddressDialog.close();
    activeDeliveryRequestId = null;

    showToast(
      result.message || "Delivery address submitted successfully!"
    );

    await loadExchangeRequests();

  } catch (error) {
    console.error("Delivery address submission error:", error);
    showToast(error.message || "Unable to submit delivery address.");

  } finally {
    confirmDeliveryAddressBtn.disabled = false;
    confirmDeliveryAddressBtn.textContent = "Confirm Delivery Address";
  }
});

// --------------------------------------------------
// LOAD MY DELIVERIES
// --------------------------------------------------

async function loadDeliveries() {

  const deliveriesContent = document.getElementById("deliveriesContent");

  if (!deliveriesContent) return;

  if (!loggedInUser) {
    deliveriesContent.innerHTML =
      '<p class="empty-state">Please log in to view your deliveries.</p>';
    return;
  }

  deliveriesContent.innerHTML =
    '<p class="empty-state">Loading your deliveries...</p>';

  try {

    await loadExchangeRequests();

    const allRequests = [
      ...(sentRequests || []),
      ...(receivedRequests || [])
    ];

    const eligibleRequests = allRequests.filter(request =>
      ["Accepted", "Completed"].includes(request.status)
    );

    const uniqueRequests = [
      ...new Map(
        eligibleRequests.map(request => [
          request.request_id,
          request
        ])
      ).values()
    ];

    if (uniqueRequests.length === 0) {
      deliveriesContent.innerHTML = `
        <p class="empty-state">
          No accepted exchanges yet. Your delivery details will appear here
          once an exchange is accepted.
        </p>
      `;
      return;
    }

    // FETCH DELIVERY DETAILS
    const deliveryResults = await Promise.all(
      uniqueRequests.map(async request => {

        const response = await fetch(
          `${API_URL}/api/exchange-requests/${request.request_id}/deliveries`,
          {
            method: "GET",
            credentials: "include"
          }
        );

        const result = await response.json();

        if (!response.ok) {
          throw new Error(
            result.error || "Unable to load delivery information."
          );
        }

        return {
          request,
          deliveries: result.deliveries || []
        };
      })
    );

    const deliveryItems = deliveryResults.flatMap(item =>
      item.deliveries.map(delivery => ({
        request: item.request,
        delivery
      }))
    );

    if (deliveryItems.length === 0) {
      deliveriesContent.innerHTML = `
        <p class="empty-state">
          Your exchange is accepted. Delivery details will appear after
          both participants select their delivery addresses.
        </p>
      `;
      return;
    }

    // FETCH TRACKING HISTORY
    const deliveriesWithHistory = await Promise.all(
      deliveryItems.map(async item => {

        try {

          const response = await fetch(
            `${API_URL}/api/deliveries/${item.delivery.delivery_id}/tracking-history`,
            {
              method: "GET",
              credentials: "include"
            }
          );

          if (!response.ok) {
            return {
              ...item,
              history: []
            };
          }

          const result = await response.json();

          return {
            ...item,
            history: result.history || []
          };

        } catch (error) {

          console.error("Tracking history error:", error);

          return {
            ...item,
            history: []
          };
        }
      })
    );

    const currentUserId = Number(loggedInUser.user_id);

    // RENDER DELIVERY CARDS
    deliveriesContent.innerHTML = deliveriesWithHistory.map(item => {

      const delivery = item.delivery;
      const request = item.request;
      const history = item.history;

      const deliveryId = delivery.delivery_id;

      const isSender =
        Number(delivery.sender_id) === currentUserId;

      const direction = isSender
        ? "Outgoing Delivery"
        : "Incoming Delivery";

      const status = delivery.delivery_status || "Pending";

      const senderId = Number(delivery.sender_id);
      const requesterId = Number(request.requester_id);

      const bookTitle = senderId === requesterId
        ? (request.offered_book_title || request.requested_book_title)
        : request.requested_book_title;

      const courier = delivery.courier_name || "Not added yet";
      const tracking = delivery.tracking_number || "Not added yet";

      const senderAddress = delivery.sender_address || "Not available";
      const receiverAddress = delivery.receiver_address || "Not available";

      // GPS CONTROL PERMISSIONS
      const canShareGPS =
        isSender &&
        !["Confirmed", "Failed", "Delivered"].includes(status);

      // SHOW MAP ONLY FOR ACTIVE DELIVERIES
      const canShowLiveMap =
        !["Confirmed", "Failed", "Delivered"].includes(status);

      // BUILD DELIVERY TIMELINE
      const timelineHTML = history.length > 0
        ? `
          <div class="delivery-timeline">

            <h4>Delivery Timeline</h4>

            <div class="timeline-events">

              ${history.map(event => {

                const eventDate = event.created_at
                  ? new Date(event.created_at)
                  : null;

                const formattedDate =
                  eventDate && !isNaN(eventDate.getTime())
                    ? eventDate.toLocaleString()
                    : "Date unavailable";

                return `
                  <div class="timeline-event">

                    <div class="timeline-marker"></div>

                    <div class="timeline-event-content">

                      <strong>
                        ${escapeDeliveryText(event.status)}
                      </strong>

                      <p>
                        ${escapeDeliveryText(
                          event.description || "Delivery status updated."
                        )}
                      </p>

                      <small>
                        ${escapeDeliveryText(formattedDate)}
                      </small>

                    </div>

                  </div>
                `;

              }).join("")}

            </div>

          </div>
        `
        : `
          <div class="delivery-timeline">
            <h4>Delivery Timeline</h4>
            <p class="empty-state">
              No tracking updates available yet.
            </p>
          </div>
        `;

      return `
        <div class="delivery-card">

          <div class="delivery-card-header">
            <div>
              <span class="eyebrow">
                ${direction}
              </span>

              <h3>
                ${escapeDeliveryText(bookTitle)}
              </h3>
            </div>

            <span class="delivery-status">
              ${escapeDeliveryText(status)}
            </span>
          </div>

          <div class="delivery-details">

            <p>
              <strong>Pickup Address:</strong>
              ${escapeDeliveryText(senderAddress)}
            </p>

            <p>
              <strong>Delivery Address:</strong>
              ${escapeDeliveryText(receiverAddress)}
            </p>

            <p>
              <strong>Courier:</strong>
              ${escapeDeliveryText(courier)}
            </p>

            <p>
              <strong>Tracking Number:</strong>
              ${escapeDeliveryText(tracking)}
            </p>

          </div>

          <!-- LIVE GPS TRACKING MAP -->

          ${
            canShowLiveMap
              ? `
                <div class="live-tracking-section">

                  <h4>Live Parcel Tracking</h4>

                  ${
                    canShareGPS
                      ? `
                        <div class="gps-controls">

                          <button
                            type="button"
                            class="btn btn-primary start-gps-btn"
                            data-delivery-id="${deliveryId}">
                            Start GPS Sharing
                          </button>

                          <button
                            type="button"
                            class="btn btn-outline stop-gps-btn"
                            data-delivery-id="${deliveryId}">
                            Stop GPS Sharing
                          </button>

                        </div>
                      `
                      : ""
                  }

                  <div
                    id="delivery-map-${deliveryId}"
                    class="delivery-live-map">
                    Loading map...
                  </div>

                  <p
                    class="gps-location-status"
                    id="gps-status-${deliveryId}">
                    Waiting for courier GPS location...
                  </p>

                </div>
              `
              : ""
          }

          ${timelineHTML}

          ${
            isSender &&
            !["Confirmed", "Failed", "Delivered"].includes(status)
              ? `
                <form class="delivery-tracking-form"
                      data-delivery-id="${deliveryId}">

                  <h4>Update Shipment</h4>

                  <label>
                    Courier Name
                    <input type="text"
                           name="courier_name"
                           value="${escapeDeliveryText(delivery.courier_name || "")}"
                           placeholder="Enter courier name">
                  </label>

                  <label>
                    Tracking Number
                    <input type="text"
                           name="tracking_number"
                           value="${escapeDeliveryText(delivery.tracking_number || "")}"
                           placeholder="Enter tracking number">
                  </label>

                  <label>
                    Delivery Status
                    <select name="delivery_status">
                      ${
                        ["Pending", "Ready for Pickup", "Shipped",
                         "In Transit", "Delivered", "Failed"].map(option => `
                          <option value="${option}"
                            ${status === option ? "selected" : ""}>
                            ${option}
                          </option>
                        `).join("")
                      }
                    </select>
                  </label>

                  <button type="submit" class="btn btn-primary">
                    Update Delivery
                  </button>

                </form>
              `
              : ""
          }

          ${
            !isSender && status === "Delivered"
              ? `
                <button class="btn btn-primary confirm-delivery-btn"
                        data-delivery-id="${deliveryId}">
                  Confirm Receipt
                </button>
              `
              : ""
          }

          ${
            status === "Confirmed"
              ? '<p class="delivery-confirmed">Delivery confirmed successfully.</p>'
              : ""
          }

        </div>
      `;

    }).join("");

    // INITIALIZE MAPS ONLY FOR ACTIVE DELIVERIES
    deliveriesWithHistory.forEach(item => {

      const delivery = item.delivery;
      const deliveryId = delivery.delivery_id;
      const status = delivery.delivery_status || "Pending";

      if (["Confirmed", "Failed", "Delivered"].includes(status)) {
        return;
      }

      initializeDeliveryMap(deliveryId);

      startDeliveryGPSPolling(deliveryId);

    });

    // START GPS SHARING BUTTON
    document.querySelectorAll(".start-gps-btn").forEach(button => {

      button.addEventListener("click", () => {

        const deliveryId = Number(button.dataset.deliveryId);

        startDeliveryGPS(deliveryId);

      });

    });

    // STOP GPS SHARING BUTTON
    document.querySelectorAll(".stop-gps-btn").forEach(button => {

      button.addEventListener("click", () => {

        const deliveryId = Number(button.dataset.deliveryId);

        stopDeliveryGPS(deliveryId);

      });

    });

  } catch (error) {

    console.error("Load deliveries error:", error);

    deliveriesContent.innerHTML = `
      <p class="empty-state">
        Unable to load your deliveries. Please try again.
      </p>
    `;

  }
}


// ESCAPE DYNAMIC TEXT
function escapeDeliveryText(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[character]);
}

// --------------------------------------------------
// DELIVERY TRACKING AND RECEIPT CONFIRMATION
// --------------------------------------------------

const deliveriesContentElement =
  document.getElementById("deliveriesContent");


// UPDATE SHIPMENT DETAILS
deliveriesContentElement.addEventListener("submit", async event => {

  const form = event.target.closest(".delivery-tracking-form");

  if (!form) return;

  event.preventDefault();

  if (!loggedInUser || !csrfToken) {
    showToast("Please log in again.");
    return;
  }

  const deliveryId = Number(form.dataset.deliveryId);
  const formData = new FormData(form);

  const deliveryData = {
    courier_name: formData.get("courier_name").trim(),
    tracking_number: formData.get("tracking_number").trim(),
    delivery_status: formData.get("delivery_status")
  };

  const submitButton = form.querySelector(
    'button[type="submit"]'
  );

  submitButton.disabled = true;
  submitButton.textContent = "Updating...";

  try {

    const response = await fetch(
      `${API_URL}/api/deliveries/${deliveryId}/tracking`,
      {
        method: "PUT",
        credentials: "include",

        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrfToken
        },

        body: JSON.stringify(deliveryData)
      }
    );

    const result = await response.json();

    if (!response.ok) {
      throw new Error(
        result.error || "Unable to update shipment."
      );
    }

    showToast(
      result.message || "Shipment updated successfully!"
    );

    await loadDeliveries();

  } catch (error) {

    console.error("Update delivery error:", error);

    showToast(
      error.message || "Unable to update shipment."
    );

  } finally {

    submitButton.disabled = false;
    submitButton.textContent = "Update Delivery";

  }

});


// CONFIRM RECEIPT
deliveriesContentElement.addEventListener("click", async event => {

  const button = event.target.closest(".confirm-delivery-btn");

  if (!button) return;

  if (!loggedInUser || !csrfToken) {
    showToast("Please log in again.");
    return;
  }

  const deliveryId = Number(button.dataset.deliveryId);

  button.disabled = true;
  button.textContent = "Confirming...";

  try {

    const response = await fetch(
      `${API_URL}/api/deliveries/${deliveryId}/confirm`,
      {
        method: "POST",
        credentials: "include",

        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrfToken
        },

        body: JSON.stringify({})
      }
    );

    const result = await response.json();

    if (!response.ok) {
      throw new Error(
        result.error || "Unable to confirm receipt."
      );
    }

    showToast(
      result.message || "Book receipt confirmed successfully!"
    );

    await loadDeliveries();

  } catch (error) {

    console.error("Confirm delivery error:", error);

    showToast(
      error.message || "Unable to confirm receipt."
    );

  } finally {

    button.disabled = false;
    button.textContent = "Confirm Receipt";

  }

});

// --------------------------------------------------
// CREDIT SYSTEM
// --------------------------------------------------

function createCreditSection() {
  const overview = document.getElementById("shelf-overview");

  if (!overview || document.getElementById("creditDashboard")) {
    return;
  }

  const creditSection = document.createElement("div");

  creditSection.id = "creditDashboard";
  creditSection.className = "credit-dashboard";

  creditSection.innerHTML = `
    <div class="credit-dashboard-heading">
      <div>
        <span class="eyebrow">BOOKLOOP WALLET</span>
        <h3>Your exchange credits</h3>
        <p>Earn credits by sharing books with other readers.</p>
      </div>
    </div>

    <div class="credit-stats">

      <div class="credit-stat-card">
        <span>Total balance</span>
        <strong id="creditBalance">--</strong>
      </div>

      <div class="credit-stat-card">
        <span>Available credits</span>
        <strong id="availableCredits">--</strong>
      </div>

      <div class="credit-stat-card">
        <span>Reserved credits</span>
        <strong id="reservedCredits">--</strong>
      </div>

    </div>

    <div class="credit-history">
      <h4>Recent credit activity</h4>

      <div id="creditTransactions">
        <p>Loading transactions...</p>
      </div>
    </div>
  `;

  overview.prepend(creditSection);
}

async function loadCredits() {
  if (!loggedInUser) {
    creditData = null;

    const dashboard = document.getElementById("creditDashboard");

    if (dashboard) {
      dashboard.remove();
    }

    return;
  }

  createCreditSection();

  try {
    console.log("Frontend logged-in user:", loggedInUser.user_id);

const response = await fetch(
  `${API_URL}/api/credits/${loggedInUser.user_id}`,
  {
    method: "GET",
    credentials: "include"
  }
);

    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.error || "Could not load credits.");
    }

    creditData = result;

    document.getElementById("creditBalance").textContent =
      result.balance;

    document.getElementById("availableCredits").textContent =
      result.available_balance;

    document.getElementById("reservedCredits").textContent =
      result.reserved_balance;

    const transactionContainer =
      document.getElementById("creditTransactions");

    const transactions = result.transactions || [];

    if (transactions.length === 0) {
      transactionContainer.innerHTML =
        `<p class="empty-state">No credit activity yet.</p>`;
      return;
    }

    transactionContainer.innerHTML = transactions.map(transaction => {

      const isSpent = transaction.transaction_type === "Spent";

      return `
        <div class="credit-transaction">

          <div>
            <strong>${escapeHTML(transaction.transaction_type)}</strong>

            <p>${escapeHTML(
              transaction.description || "Credit activity"
            )}</p>

            <small>
              ${escapeHTML(
                new Date(transaction.created_at).toLocaleString()
              )}
            </small>
          </div>

          <strong class="${isSpent ? "credit-negative" : "credit-positive"}">
            ${isSpent ? "-" : "+"}${escapeHTML(transaction.amount)}
          </strong>

        </div>
      `;
    }).join("");

  } catch (error) {
    console.error("Credit loading error:", error);

    const transactionContainer =
      document.getElementById("creditTransactions");

    if (transactionContainer) {
      transactionContainer.innerHTML =
        `<p class="empty-state">Could not load credit activity.</p>`;
    }
  }
}


// --------------------------------------------------
// WISHLIST
// --------------------------------------------------

// Each user gets a separate wishlist in localStorage.

function getWishlistStorageKey() {
  if (!loggedInUser || !loggedInUser.user_id) {
    return null;
  }

  return `bookloopWishlist_${loggedInUser.user_id}`;
}

// Load the wishlist belonging to the logged-in user.

function loadWishlistForCurrentUser() {
  const key = getWishlistStorageKey();

  if (!key) {
    savedBookKeys = [];
    return;
  }

  try {
    savedBookKeys = JSON.parse(
      localStorage.getItem(key) || "[]"
    ).map(String);
  } catch (error) {
    console.error("Wishlist loading error:", error);
    savedBookKeys = [];
  }

  syncWishlistHeartButtons();
  updateSavedCount();
}

// Save the current user's wishlist.

function saveWishlist() {
  const key = getWishlistStorageKey();

  if (!key) return;

  localStorage.setItem(
    key,
    JSON.stringify(savedBookKeys)
  );
}

// Update heart icons throughout the page.

function syncWishlistHeartButtons() {
  document.querySelectorAll("#bookGrid .book-card").forEach(card => {
    const button = card.querySelector(".heart-btn");

    if (!button) return;

    const bookKey = String(card.dataset.bookKey);

    const isSaved = loggedInUser &&
      savedBookKeys.includes(bookKey);

    button.classList.toggle("liked", Boolean(isSaved));
    button.textContent = isSaved ? "♥" : "♡";
  });
}

// Update saved book count.

function updateSavedCount() {
  const countElement = document.getElementById("statSaved");

  if (!countElement) return;

  countElement.textContent = String(
    loggedInUser ? savedBookKeys.length : 0
  ).padStart(2, "0");
}

// Handle wishlist heart button.

function attachHeartAction(button, bookKey) {
  if (!button) return;

  bookKey = String(bookKey);

  const isSaved = loggedInUser &&
    savedBookKeys.includes(bookKey);

  button.classList.toggle("liked", Boolean(isSaved));
  button.textContent = isSaved ? "♥" : "♡";

  button.addEventListener("click", () => {

    if (!loggedInUser) {
      showToast("Please log in to save books to your wishlist.");
      loginDialog.showModal();
      return;
    }

    if (savedBookKeys.includes(bookKey)) {

      savedBookKeys = savedBookKeys.filter(
        key => key !== bookKey
      );

      showToast("Removed from your wishlist.");

    } else {

      savedBookKeys.push(bookKey);

      showToast("Added to your wishlist.");

    }

    saveWishlist();
    updateSavedCount();
    syncWishlistHeartButtons();
    renderWishlist();
  });
}

// Display the current user's saved books.

function renderWishlist() {
  const wishlistGrid = document.getElementById("wishlistGrid");
  const wishlistEmpty = document.getElementById("wishlistEmpty");

  if (!wishlistGrid || !wishlistEmpty) return;

  wishlistGrid.innerHTML = "";

  if (!loggedInUser) {
    wishlistEmpty.classList.remove("hidden");
    updateSavedCount();
    return;
  }

  const allCards = document.querySelectorAll(
    "#bookGrid .book-card"
  );

  allCards.forEach(originalCard => {

    const key = String(originalCard.dataset.bookKey);

    if (!savedBookKeys.includes(key)) return;

    const card = originalCard.cloneNode(true);

    const heartButton = card.querySelector(".heart-btn");

    if (heartButton) {
      heartButton.classList.add("liked");
      heartButton.textContent = "♥";

      heartButton.addEventListener("click", () => {

        savedBookKeys = savedBookKeys.filter(
          item => item !== key
        );

        saveWishlist();
        updateSavedCount();
        syncWishlistHeartButtons();
        renderWishlist();

        showToast("Removed from your wishlist.");
      });
    }

    const requestButton = card.querySelector(".request-btn");

    if (requestButton) {
      attachRequestAction(requestButton);
    }

    wishlistGrid.appendChild(card);
  });

  wishlistEmpty.classList.toggle(
    "hidden",
    wishlistGrid.children.length > 0
  );

  updateSavedCount();
}

// Attach wishlist functionality to sample books.

document.querySelectorAll("#bookGrid .book-card").forEach(card => {

  attachHeartAction(
    card.querySelector(".heart-btn"),
    card.dataset.bookKey
  );

});


// --------------------------------------------------
// SEARCH AND FILTERS
// --------------------------------------------------

function filterBooks() {
  const query = (
    document.getElementById("heroSearch").value || ""
  ).trim().toLowerCase();

  const selectedCategory =
    document.querySelector(".chip.selected")?.dataset.category || "All";

  const condition = document.getElementById("conditionFilter").value;

  let visible = 0;

  document.querySelectorAll("#bookGrid .book-card").forEach(card => {
    const matchesQuery = !query ||
      (
        card.dataset.title + " " +
        card.dataset.author + " " +
        card.dataset.category
      ).toLowerCase().includes(query);

    const matchesCategory = selectedCategory === "All" ||
      card.dataset.category === selectedCategory;

    const matchesCondition = condition === "All" ||
      card.dataset.condition === condition;

    const show = matchesQuery && matchesCategory && matchesCondition;

    card.classList.toggle("hidden", !show);

    if (show) visible++;
  });

  document.getElementById("emptyState").classList.toggle(
    "hidden",
    visible > 0
  );
}

document.getElementById("heroSearchForm").addEventListener("submit", event => {
  event.preventDefault();

  filterBooks();

  document.getElementById("explore").scrollIntoView({
    behavior: "smooth"
  });
});

document.querySelectorAll(".chip").forEach(chip => {
  chip.addEventListener("click", () => {
    document.querySelectorAll(".chip").forEach(item => {
      item.classList.remove("selected");
    });

    chip.classList.add("selected");

    filterBooks();
  });
});

document.getElementById("conditionFilter").addEventListener(
  "change",
  filterBooks
);

// --------------------------------------------------
// ACCEPTANCE CONFIRMATION POPUP
// --------------------------------------------------

const acceptanceDialog = document.createElement("dialog");

acceptanceDialog.id = "acceptanceDialog";
acceptanceDialog.className = "modal small-modal";

acceptanceDialog.innerHTML = `
  <div class="acceptance-content">

    <div class="acceptance-icon">📚</div>

    <span class="eyebrow">BOOKLOOP EXCHANGE</span>

    <h2>Accept this exchange?</h2>

    <p>
      By accepting this request, you agree to reserve your book
      for this reader. You can complete the exchange after both
      users confirm.
    </p>

    <div class="acceptance-actions">

      <button type="button" class="btn btn-outline"
        id="cancelAcceptBtn">
        Go Back
      </button>

      <button type="button" class="btn btn-primary"
        id="confirmAcceptBtn">
        Yes, Accept Request
      </button>

    </div>
  </div>
`;

document.body.appendChild(acceptanceDialog);

let activeAcceptRequestId = null;

document.getElementById("cancelAcceptBtn").addEventListener("click", () => {
  acceptanceDialog.close();
  activeAcceptRequestId = null;
});

document.getElementById("confirmAcceptBtn").addEventListener(
  "click",
  async () => {

    if (!activeAcceptRequestId) return;

    const button = document.getElementById("confirmAcceptBtn");

    button.disabled = true;

    const success = await updateRequestStatus(
      activeAcceptRequestId,
      "accept"
    );

    button.disabled = false;

    if (success) {
      acceptanceDialog.close();
      activeAcceptRequestId = null;
    }
  }
);

function openAcceptanceDialog(requestId) {
  activeAcceptRequestId = requestId;
  acceptanceDialog.showModal();
}

// --------------------------------------------------
// REJECTION REASON DIALOG
// --------------------------------------------------

const rejectionDialog = document.createElement("dialog");

rejectionDialog.id = "rejectionDialog";
rejectionDialog.className = "modal small-modal";

rejectionDialog.innerHTML = `
  <div class="modal-heading">

    <div>
      <span class="eyebrow">BOOKLOOP EXCHANGE</span>
      <h2>Reject this request?</h2>
    </div>

    <button type="button" class="modal-close"
      id="closeRejectionDialog" aria-label="Close">
      ×
    </button>

  </div>

  <p class="muted">
    Please let the requester know why you cannot accept this exchange.
  </p>

  <label for="rejectionReasonSelect">Select a reason</label>

  <select id="rejectionReasonSelect">
    <option value="">Choose a reason</option>

    <option value="The offered book doesn't interest me.">
      The offered book doesn't interest me
    </option>

    <option value="The book condition is unsuitable.">
      The book condition is unsuitable
    </option>

    <option value="I've changed my mind about exchanging.">
      I've changed my mind about exchanging
    </option>

    <option value="The book is no longer available.">
      The book is no longer available
    </option>

    <option value="Other">Other</option>
  </select>

  <div id="customRejectionGroup" hidden>

    <label for="customRejectionReason">Enter your reason</label>

    <textarea id="customRejectionReason" rows="3"
      placeholder="Write your reason here..."></textarea>

  </div>

  <p id="rejectionError" class="form-error"></p>

  <button type="button" class="btn btn-primary btn-full"
    id="submitRejectionBtn">
    Confirm rejection
  </button>
`;

document.body.appendChild(rejectionDialog);

let activeRejectionRequestId = null;

const rejectionReasonSelect =
  document.getElementById("rejectionReasonSelect");

const customRejectionGroup =
  document.getElementById("customRejectionGroup");

const customRejectionReason =
  document.getElementById("customRejectionReason");

rejectionReasonSelect.addEventListener("change", () => {
  customRejectionGroup.hidden =
    rejectionReasonSelect.value !== "Other";

  document.getElementById("rejectionError").textContent = "";
});

document.getElementById("closeRejectionDialog")
  .addEventListener("click", () => {
    rejectionDialog.close();
  });

function openRejectionDialog(requestId) {
  activeRejectionRequestId = requestId;

  rejectionReasonSelect.value = "";
  customRejectionReason.value = "";

  customRejectionGroup.hidden = true;

  document.getElementById("rejectionError").textContent = "";

  rejectionDialog.showModal();
}

// --------------------------------------------------
// REAL EXCHANGE REQUESTS
// --------------------------------------------------

function attachRequestAction(button) {
  if (!button) return;

  button.addEventListener("click", () => {

    if (!loggedInUser) {
      showToast("Please log in before requesting a book.");
      loginDialog.showModal();
      return;
    }

    const card = button.closest(".book-card");
    const bookId = card?.dataset.bookId;

    if (!bookId) {
      showToast(
        "This is a sample book. You can request books uploaded by members."
      );
      return;
    }

    activeRequestBookId = Number(bookId);

    activeRequestBook =
      button.dataset.book || card.dataset.title;

    document.getElementById("requestMessage").textContent =
      `You are requesting "${activeRequestBook}". Choose an exchange type and send your request to its owner.`;

    populateOfferBooks();

    document.getElementById("requestType").value = "Direct Swap";
    document.getElementById("requestNote").value = "";

    updateOfferBookVisibility();

    requestDialog.showModal();
  });
}

// --------------------------------------------------
// POPULATE OFFER BOOKS
// --------------------------------------------------
function populateOfferBooks() {
  const offerSelect = document.getElementById("offerBook");

  offerSelect.innerHTML =
    '<option value="">Choose your book</option>';

  const myBooks = availableBooks.filter(book =>
    loggedInUser &&
    Number(book.user_id) === Number(loggedInUser.user_id) &&
    Number(book.book_id) !== Number(activeRequestBookId) &&
    book.status === "Available" &&
    !book.has_pending_request
  );

  myBooks.forEach(book => {
    const option = document.createElement("option");

    option.value = book.book_id;
    option.textContent = book.title;

    offerSelect.appendChild(option);
  });

  if (myBooks.length === 0) {
    offerSelect.innerHTML =
      '<option value="">No available books to offer</option>';
  }
}

function updateOfferBookVisibility() {
  const requestType = document.getElementById("requestType").value;

  const offerGroup = document.getElementById("offerBookGroup");
  const offerSelect = document.getElementById("offerBook");

  const directSwap = requestType === "Direct Swap";

  offerGroup.hidden = !directSwap;
  offerSelect.required = directSwap;
}

document.getElementById("requestType").addEventListener(
  "change",
  updateOfferBookVisibility
);

document.querySelectorAll("#bookGrid .request-btn").forEach(button => {
  attachRequestAction(button);
});

// --------------------------------------------------
// SEND EXCHANGE REQUEST
// --------------------------------------------------

document.getElementById("sendRequestBtn").addEventListener(
  "click",
  async () => {

    if (!loggedInUser) {
      showToast("Please log in before sending a request.");

      requestDialog.close();
      loginDialog.showModal();

      return;
    }

    if (!activeRequestBookId) {
      showToast("Please select a valid book.");
      return;
    }

    const requestType = document.getElementById("requestType").value;

    const offeredBookId =
      document.getElementById("offerBook").value;

    const message =
      document.getElementById("requestNote").value.trim();

    if (requestType === "Direct Swap" && !offeredBookId) {
      showToast("Please select a book to offer.");
      return;
    }

    const body = {
      requester_id: loggedInUser.user_id,
      requested_book_id: activeRequestBookId,

      offered_book_id: requestType === "Direct Swap"
        ? Number(offeredBookId)
        : null,

      request_type: requestType,
      message: message
    };

    const sendButton = document.getElementById("sendRequestBtn");

    const errorElement =
    document.getElementById("requestErrorMessage");

// Clear any previous error message
errorElement.textContent = "";
errorElement.hidden = true;

sendButton.disabled = true;

try {

  const response = await fetch(
    `${API_URL}/api/exchange-requests`,
    {
      method: "POST",
      credentials: "include",

      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken
      },

      body: JSON.stringify(body)
    }
  );

      const result = await response.json();

if (!response.ok) {
    errorElement.textContent =
        result.error || "Could not send exchange request.";

    errorElement.hidden = false;
    return;
}

      requestDialog.close();

      document.getElementById("offerBook").value = "";
      document.getElementById("requestNote").value = "";

      showToast("Exchange request sent successfully!");

      await loadExchangeRequests();
      await loadCredits();

    } catch (error) {
      console.error("Send request error:", error);
      showToast("Unable to connect to the server.");

    } finally {
      sendButton.disabled = false;
    }
  }
);

// --------------------------------------------------
// LOAD REQUESTS FROM MYSQL
// --------------------------------------------------


async function loadExchangeRequests() {

  const container = document.getElementById(
    "exchangeRequestsContent"
  );

  if (!container) return;

  if (!loggedInUser) {
    sentRequests = [];
    receivedRequests = [];
    renderExchangeRequests();
    updateRequestCount();
    return;
  }

  try {
    const response = await fetch(
      `${API_URL}/api/exchange-requests?user_id=${loggedInUser.user_id}`,
      {
        method: "GET",
        credentials: "include"
      }
    );

    const result = await response.json();

    if (!response.ok) {
      throw new Error(
        result.error || "Could not load requests."
      );
    }

    sentRequests = result.sent_requests || [];
    receivedRequests = result.received_requests || [];

    renderExchangeRequests();
    updateRequestCount();

  } catch (error) {
    console.error("Load requests error:", error);

    container.innerHTML = `
      <p class="empty-state">
        Could not load exchange requests. Please try again.
      </p>
    `;
  }
}


// --------------------------------------------------
// CONFIRM EXCHANGE COMPLETION
// --------------------------------------------------

async function confirmExchange(requestId) {
  if (!loggedInUser || !csrfToken) {
    showToast("Please log in first.");
    return;
  }

  try {
    const response = await fetch(
      `${API_URL}/api/exchange-requests/${requestId}/confirm`,
      {
        method: "POST",
        credentials: "include",

        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrfToken
        },

        body: JSON.stringify({})
      }
    );

    const result = await response.json();

    if (!response.ok) {
      showToast(result.error || "Could not confirm the exchange.");
      return;
    }

    showToast(
      result.message || "Exchange confirmation recorded."
    );

    await loadExchangeRequests();
    await loadBooks();
    await loadCredits();

  } catch (error) {
    console.error("Exchange confirmation error:", error);
    showToast("Unable to connect to the server.");
  }
}

// --------------------------------------------------
// RENDER SENT AND RECEIVED REQUESTS
// --------------------------------------------------


function renderExchangeRequests() {
  const container =
    document.getElementById("exchangeRequestsContent");

  if (!loggedInUser) {
    container.innerHTML = `
      <p class="empty-state">
        Please log in to view your exchange requests.
      </p>
    `;
    return;
  }

  let html = `
    <h3>Requests received</h3>
  `;

  // -----------------------------------------------
  // RECEIVED REQUESTS
  // -----------------------------------------------

  if (receivedRequests.length === 0) {
    html += `
      <p class="empty-state">
        You haven't received any requests yet.
      </p>
    `;
  } else {
    html += receivedRequests.map(request => {

      const requesterConfirmed =
        Number(request.requester_confirmed) === 1 ||
        request.requester_confirmed === true;

      const ownerConfirmed =
        Number(request.owner_confirmed) === 1 ||
        request.owner_confirmed === true;

      let confirmationHTML = "";

      if (request.status === "Accepted") {

        if (!ownerConfirmed) {
          confirmationHTML = `
            <p class="confirmation-info">
              The requester has ${
                requesterConfirmed
                  ? "confirmed receiving the book"
                  : "not yet confirmed receiving the book"
              }.
            </p>

            <button class="btn btn-primary confirm-exchange-btn"
              data-request-id="${request.request_id}">
              Confirm Handed Over
            </button>
          `;
        } else {
          confirmationHTML = `
            <p class="confirmation-info">
              You confirmed handing over the book.
              Waiting for the requester to confirm.
            </p>
          `;
        }
      }

      const ownerCanCancel =
        request.status === "Accepted" &&
        !ownerConfirmed &&
        !requesterConfirmed;

      return `
        <div class="request-history-card">

          <h4>${escapeHTML(request.requested_book_title)}</h4>

          <p>
            Requested by: ${escapeHTML(request.requester_name)}
          </p>

          <p>
            Exchange type: ${escapeHTML(request.request_type)}
          </p>

          ${
            request.offered_book_title
              ? `<p>Offered book: ${escapeHTML(request.offered_book_title)}</p>`
              : ""
          }

          ${
            request.message
              ? `<p>Message: ${escapeHTML(request.message)}</p>`
              : ""
          }

          <small>
            ${escapeHTML(new Date(request.created_at).toLocaleString())}
          </small>

          <span class="status-pill">
            ${escapeHTML(request.status)}
          </span>

          ${
            request.status === "Rejected" && request.rejection_reason
              ? `
                <div class="rejection-reason">
                  <strong>Reason for rejection:</strong>
                  <p>${escapeHTML(request.rejection_reason)}</p>
                </div>
              `
              : ""
          }

          ${
            request.status === "Pending"
              ? `
                <div class="request-actions">

                  <button class="btn btn-primary accept-request-btn"
                    data-request-id="${request.request_id}">
                    Accept
                  </button>

                  <button class="btn btn-outline reject-request-btn"
                    data-request-id="${request.request_id}">
                    Reject
                  </button>

                </div>
              `
              : ""
          }

          ${confirmationHTML}
          ${
  request.status === "Accepted"
    ? `
      <button
  type="button"
  class="btn btn-primary choose-delivery-address-btn"
  data-request-id="${Number(request.request_id)}">
  📦 Choose Delivery Address
</button>

<button
  type="button"
  class="btn btn-outline open-exchange-chat-btn"
  data-request-id="${Number(request.request_id)}">
  💬 Chat
</button>
    `
    : ""
}
          ${
            ownerCanCancel
              ? `
                <button class="btn btn-outline cancel-request-btn"
                  data-request-id="${request.request_id}">
                  Cancel Exchange
                </button>
              `
              : ""
          }

          ${
  request.status === "Completed"
    ? `
      <div class="review-action-section">

        <p class="confirmation-info">
          Exchange completed successfully!
        </p>

        ${
          Number(request.review_submitted) === 0
            ? `
              <button
                type="button"
                class="btn btn-primary review-exchange-btn"
                data-request-id="${request.request_id}"
                data-has-book="${request.request_type === "Direct Swap" ? "true" : "false"}">
                Write a Review
              </button>
            `
            : `
              <p class="confirmation-info">
                You have already submitted your review.
              </p>
            `
        }

      </div>
    `
    : ""
}
</div>
      `;
    }).join("");
  }

  // -----------------------------------------------
  // SENT REQUESTS
  // -----------------------------------------------

  html += `<h3>Requests sent</h3>`;

  if (sentRequests.length === 0) {
    html += `
      <p class="empty-state">
        You haven't sent any requests yet.
      </p>
    `;
  } else {
    html += sentRequests.map(request => {

      const requesterConfirmed =
        Number(request.requester_confirmed) === 1 ||
        request.requester_confirmed === true;

      const ownerConfirmed =
        Number(request.owner_confirmed) === 1 ||
        request.owner_confirmed === true;

      let confirmationHTML = "";

      if (request.status === "Accepted") {

        if (!requesterConfirmed) {
          confirmationHTML = `
            <p class="confirmation-info">
              The owner has ${
                ownerConfirmed
                  ? "confirmed handing over the book"
                  : "not yet confirmed handing over the book"
              }.
            </p>

            <button class="btn btn-primary confirm-exchange-btn"
              data-request-id="${request.request_id}">
              Confirm Received
            </button>
          `;
        } else {
          confirmationHTML = `
            <p class="confirmation-info">
              You confirmed receiving the book.
              Waiting for the owner to confirm.
            </p>
          `;
        }
      }

      return `
        <div class="request-history-card">

          <h4>${escapeHTML(request.requested_book_title)}</h4>

          <p>
            Book owner: ${escapeHTML(request.owner_name)}
          </p>

          <p>
            Exchange type: ${escapeHTML(request.request_type)}
          </p>

          ${
            request.offered_book_title
              ? `<p>You offered: ${escapeHTML(request.offered_book_title)}</p>`
              : ""
          }

          <small>
            ${escapeHTML(new Date(request.created_at).toLocaleString())}
          </small>

          <span class="status-pill">
            ${escapeHTML(request.status)}
          </span>

          ${
            request.status === "Rejected" && request.rejection_reason
              ? `
                <div class="rejection-reason">
                  <strong>Reason for rejection:</strong>
                  <p>${escapeHTML(request.rejection_reason)}</p>
                </div>
              `
              : ""
          }

          ${
            request.status === "Pending"
              ? `
                <button class="btn btn-outline cancel-request-btn"
                  data-request-id="${request.request_id}">
                  Cancel request
                </button>
              `
              : ""
          }

          ${confirmationHTML}
          ${
  request.status === "Accepted"
    ? `
      <button
  type="button"
  class="btn btn-primary choose-delivery-address-btn"
  data-request-id="${Number(request.request_id)}">
  📦 Choose Delivery Address
</button>

<button
  type="button"
  class="btn btn-outline open-exchange-chat-btn"
  data-request-id="${Number(request.request_id)}">
  💬 Chat
</button>

    `
    : ""
}
          ${
  request.status === "Completed"
    ? `
      <div class="review-action-section">

        <p class="confirmation-info">
          Exchange completed successfully!
        </p>

        ${
          Number(request.review_submitted) === 0
            ? `
              <button
                type="button"
                class="btn btn-primary review-exchange-btn"
                data-request-id="${request.request_id}"
                data-has-book="true">
                Write a Review
              </button>
            `
            : `
              <p class="confirmation-info">
                You have already submitted your review.
              </p>
            `
        }

      </div>
    `
    : ""
}

        </div>
      `;
    }).join("");
  }

  container.innerHTML = html;
}

// HANDLE DELIVERY ADDRESS BUTTON
document.getElementById("exchangeRequestsContent")
  .addEventListener("click", event => {

    const button = event.target.closest(
      ".choose-delivery-address-btn"
    );

    if (!button) return;

    const requestId = Number(button.dataset.requestId);

    openDeliveryAddressDialog(requestId);
  });

// HANDLE EXCHANGE CHAT BUTTON
document.getElementById("exchangeRequestsContent")
  .addEventListener("click", event => {

    const button = event.target.closest(
      ".open-exchange-chat-btn"
    );

    if (!button) return;

    const requestId = Number(button.dataset.requestId);

    openExchangeChat(requestId);
  });
// --------------------------------------------------
// ACCEPT, REJECT AND CANCEL REQUESTS
// --------------------------------------------------

async function updateRequestStatus(
  requestId,
  action,
  rejectionReason = ""
) {

  if (!loggedInUser) {
    showToast("Please log in first.");
    return false;
  }

  try {
  const response = await fetch(
    `${API_URL}/api/exchange-requests/${requestId}`,
    {
      method: "PATCH",
      credentials: "include",

      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken
      },

      body: JSON.stringify({
        action: action,
        rejection_reason: rejectionReason
      })
    }
  );

  const result = await response.json();

  if (!response.ok) {
    showToast(result.error || "Could not update request.");
    return false;
  }

  showToast(result.message);

  await loadExchangeRequests();
  await loadBooks();
  await loadCredits();

  return true;

} catch (error) {
  console.error("Request update error:", error);

  showToast("Unable to connect to the server.");

  return false;
}
}
// --------------------------------------------------
// HANDLE REQUEST BUTTONS
// --------------------------------------------------


document.addEventListener("click", async event => {

  const acceptButton =
    event.target.closest(".accept-request-btn");

  const rejectButton =
    event.target.closest(".reject-request-btn");

  const cancelButton =
    event.target.closest(".cancel-request-btn");

  const confirmButton =
    event.target.closest(".confirm-exchange-btn");

  const button =
    acceptButton || rejectButton || cancelButton || confirmButton;

  if (!button) return;

  if (!loggedInUser) {
    showToast("Please log in first.");
    return;
  }

  const requestId = button.dataset.requestId;

  if (acceptButton) {

    openAcceptanceDialog(requestId);

  } else if (rejectButton) {

    openRejectionDialog(requestId);

  } else if (cancelButton) {

    pendingCancelRequestId = requestId;
    cancelConfirmDialog.showModal();

  } else if (confirmButton) {

    button.disabled = true;

    await confirmExchange(requestId);

    button.disabled = false;
  }
});

const cancelConfirmDialog = document.getElementById("cancelConfirmDialog");
const closeCancelDialog = document.getElementById("closeCancelDialog");
const keepExchangeBtn = document.getElementById("keepExchangeBtn");
const confirmCancelBtn = document.getElementById("confirmCancelBtn");

// Close custom cancellation dialog
function closeCancelConfirmation() {
  cancelConfirmDialog.close();
  pendingCancelRequestId = null;
}

closeCancelDialog.addEventListener("click", closeCancelConfirmation);

keepExchangeBtn.addEventListener("click", closeCancelConfirmation);

// Confirm cancellation
confirmCancelBtn.addEventListener("click", async () => {

  if (!pendingCancelRequestId) return;

  const requestId = pendingCancelRequestId;

  confirmCancelBtn.disabled = true;
  confirmCancelBtn.textContent = "Cancelling...";

  const success = await updateRequestStatus(
    requestId,
    "cancel"
  );

  confirmCancelBtn.disabled = false;
  confirmCancelBtn.textContent = "Yes, Cancel Exchange";

  if (success) {
    closeCancelConfirmation();
  }
});


// --------------------------------------------------
// CONFIRM REJECTION
// --------------------------------------------------

document.getElementById("submitRejectionBtn")
  .addEventListener("click", async () => {

    const selectedReason = rejectionReasonSelect.value;

    let finalReason = "";

    if (!selectedReason) {

      document.getElementById("rejectionError").textContent =
        "Please select a rejection reason.";

      return;
    }

    if (selectedReason === "Other") {

      finalReason = customRejectionReason.value.trim();

      if (!finalReason) {

        document.getElementById("rejectionError").textContent =
          "Please enter your reason.";

        return;
      }

    } else {

      finalReason = selectedReason;

    }

    const submitButton =
      document.getElementById("submitRejectionBtn");

    submitButton.disabled = true;

    const success = await updateRequestStatus(
      activeRejectionRequestId,
      "reject",
      finalReason
    );

    submitButton.disabled = false;

    if (success) {

      rejectionDialog.close();
      activeRejectionRequestId = null;

    }
  });

// --------------------------------------------------
// REQUEST COUNT
// --------------------------------------------------

function updateRequestCount() {
  const count = loggedInUser ? sentRequests.length : 0;

  document.getElementById("statRequests").textContent =
    String(count).padStart(2, "0");
}

// --------------------------------------------------
// BOOK CONDITION
// --------------------------------------------------

function displayCondition(condition) {

  const conditions = {
    "New": "Like new",
    "Good": "Good",
    "Fair": "Well read",
    "Like new": "Like new",
    "Well read": "Well read"
  };

  return conditions[condition] || condition || "Good";
}
// --------------------------------------------------
// FETCH BOOK AND OWNER RATINGS
// --------------------------------------------------

async function fetchBookRating(bookId) {
  try {
    const response = await fetch(
      `${API_URL}/api/reviews/book/${bookId}`
    );

    if (!response.ok) return null;

    return await response.json();

  } catch (error) {
    console.error("Book rating error:", error);
    return null;
  }
}

async function fetchUserRating(userId) {
  try {
    const response = await fetch(
      `${API_URL}/api/reviews/user/${userId}`
    );

    if (!response.ok) return null;

    return await response.json();

  } catch (error) {
    console.error("User rating error:", error);
    return null;
  }
}


// --------------------------------------------------
// CREATE DATABASE BOOK CARD
// --------------------------------------------------

function createBookCard(book) {

  const card = document.createElement("article");

  const condition = displayCondition(book.book_condition);
  const category = book.category || "Other";

  const status = book.status || "Available";
  const hasPendingRequest =
    Boolean(book.has_pending_request) && status === "Available";

  const displayStatus = hasPendingRequest
    ? "Request Pending"
    : status;

  const statusClass = hasPendingRequest
    ? "pending"
    : status.toLowerCase();

  card.className = "book-card";

  card.dataset.title = book.title;
  card.dataset.author = book.author || "";
  card.dataset.category = category;
  card.dataset.condition = condition;
  card.dataset.bookKey = `db-${book.book_id}`;
  card.dataset.bookId = book.book_id;

  const safeTitle = escapeHTML(book.title);
  const safeAuthor = escapeHTML(book.author || "Unknown author");
  const safeCategory = escapeHTML(category);
  const safeCondition = escapeHTML(condition);
  const safeDisplayStatus = escapeHTML(displayStatus);

  const isOwner = loggedInUser &&
    Number(loggedInUser.user_id) === Number(book.user_id);

  const isAvailable = status === "Available";

  const bookImage = book.image_path
    ? `${API_URL}${book.image_path}`
    : "";

  card.innerHTML = `
    ${
      bookImage
        ? `
          <div class="book-photo-wrapper">
            <img
              class="book-photo"
              src="${escapeHTML(bookImage)}"
              alt="${safeTitle}"
              loading="lazy"
            >
          </div>
        `
        : `
          <div class="cover cover-rose">
            <span class="cover-kicker">BOOKLOOP READER</span>
            <strong>${safeTitle}</strong>
            <span class="cover-flower">✿</span>
            <small>READY FOR A NEW READER</small>
          </div>
        `
    }

    <div class="book-card-info">

      <div>
        <h3>${safeTitle}</h3>
        <p>${safeAuthor}</p>
      </div>

      <button class="heart-btn"
        aria-label="Add ${safeTitle} to wishlist">
        ♡
      </button>

    </div>

    <div class="ratings-inline">

      <span
        class="book-rating clickable-rating"
        data-book-rating="${book.book_id}"
        title="View book reviews"
      >
        Loading...
      </span>

      <span class="rating-separator">·</span>

      <span
        class="owner-rating clickable-rating"
        data-owner-rating="${book.user_id}"
        title="View exchanger reviews"
      >
        Loading...
      </span>

    </div>

    <div class="book-meta">
      <span>${safeCondition}</span>
      <span>${safeCategory}</span>
    </div>

    <div class="book-status-row">
      <span class="book-status-label">Availability</span>
      <span class="book-status-badge status-${statusClass}">
        ${safeDisplayStatus}
      </span>
    </div>

    ${
      isOwner
        ? `
          <button class="btn btn-card delete-book-btn"
            data-book-id="${book.book_id}">
            Delete book
          </button>
        `
        : isAvailable && hasPendingRequest
          ? `
            <button class="btn btn-card request-btn request-pending-btn"
              disabled
              aria-label="Exchange request already pending">
              Request Pending
            </button>
          `
          : isAvailable
            ? `
              <button class="btn btn-card request-btn"
                data-book="${safeTitle}">
                Request exchange <span>↗</span>
              </button>
            `
            : ""
    }
  `;

  // Fetch book rating
  fetchBookRating(book.book_id).then(ratingData => {

    const ratingElement = card.querySelector(
      `[data-book-rating="${book.book_id}"]`
    );

    if (!ratingElement || !ratingData) return;

    if (ratingData.total_reviews === 0) {
      ratingElement.innerHTML = `
        <span>★ New <small>Book</small></span>
      `;
    } else {
      ratingElement.innerHTML = `
        <span>★ ${Number(ratingData.average_rating).toFixed(1)}
        <small>Book</small></span>
      `;
    }

  });

  // Fetch exchanger rating
  fetchUserRating(book.user_id).then(ratingData => {

    const ratingElement = card.querySelector(
      `[data-owner-rating="${book.user_id}"]`
    );

    if (!ratingElement || !ratingData) return;

    if (ratingData.total_reviews === 0) {
      ratingElement.innerHTML = `
        <span>★ New <small>Exchanger</small></span>
      `;
    } else {
      ratingElement.innerHTML = `
        <span>★ ${Number(ratingData.average_rating).toFixed(1)}
        <small>Exchanger</small></span>
      `;
    }

  });

  return card;
}

// --------------------------------------------------
// DELETE BOOK
// --------------------------------------------------


// ==================================================
// DELETE BOOK CONFIRMATION
// ==================================================

const deleteBookDialog =
  document.getElementById("deleteBookDialog");

const confirmDeleteBookBtn =
  document.getElementById("confirmDeleteBookBtn");

const closeDeleteBookDialog =
  document.getElementById("closeDeleteBookDialog");

const keepBookBtn =
  document.getElementById("keepBookBtn");

let pendingDeleteBookId = null;


// Open the custom confirmation dialog
document.addEventListener("click", event => {

  const deleteButton =
    event.target.closest(".delete-book-btn");

  if (!deleteButton) return;

  if (!loggedInUser) {
    showToast("Please log in first.");
    return;
  }

  if (!csrfToken) {
    showToast("Your session needs to be refreshed. Please log in again.");
    return;
  }

  pendingDeleteBookId = deleteButton.dataset.bookId;

  deleteBookDialog.showModal();

});


// Close dialog using the X button
closeDeleteBookDialog.addEventListener("click", () => {

  deleteBookDialog.close();
  pendingDeleteBookId = null;

});


// Close dialog using Keep Book
keepBookBtn.addEventListener("click", () => {

  deleteBookDialog.close();
  pendingDeleteBookId = null;

});


// Confirm book removal
confirmDeleteBookBtn.addEventListener("click", async () => {

  if (!pendingDeleteBookId) return;

  const bookId = pendingDeleteBookId;

  confirmDeleteBookBtn.disabled = true;
  confirmDeleteBookBtn.textContent = "Removing...";

  try {

    const response = await fetch(
      `${API_URL}/api/books/${bookId}`,
      {
        method: "DELETE",
        credentials: "include",
        headers: {
          "X-CSRF-Token": csrfToken
        }
      }
    );

    const result = await response.json();

    if (!response.ok) {
      showToast(result.error || "Could not remove book.");
      return;
    }

    deleteBookDialog.close();
    pendingDeleteBookId = null;

    savedBookKeys = savedBookKeys.filter(
      key => key !== `db-${bookId}`
    );

    saveWishlist();

    showToast("Book removed successfully!");

    await loadBooks();

  } catch (error) {

    console.error("Delete book error:", error);

    showToast("Unable to connect to the server.");

  } finally {

    confirmDeleteBookBtn.disabled = false;
    confirmDeleteBookBtn.textContent = "Yes, Remove Book";

  }

});


// --------------------------------------------------
// LOAD BOOKS FROM MYSQL
// --------------------------------------------------

async function loadBooks() {

  try {

    const response = await fetch(`${API_URL}/api/books`);

    if (!response.ok) {
      throw new Error("Could not load books.");
    }

    const result = await response.json();

    const books = result.books || [];

    availableBooks = books;

    const bookGrid = document.getElementById("bookGrid");
    const myBooksGrid = document.getElementById("myBooksGrid");

    bookGrid.querySelectorAll("[data-database-book='true']")
      .forEach(card => {
        card.remove();
      });

    myBooksGrid.innerHTML = "";

    // Add database books to Explore

    books.forEach(book => {

      const card = createBookCard(book);

      card.dataset.databaseBook = "true";

      bookGrid.appendChild(card);

      attachHeartAction(
        card.querySelector(".heart-btn"),
        card.dataset.bookKey
      );

      attachRequestAction(
        card.querySelector(".request-btn")
      );

    });

    // Add current user's books to My Books

    const myBooks = loggedInUser
      ? books.filter(book =>
          Number(book.user_id) === Number(loggedInUser.user_id))
      : [];

    myBooks.forEach(book => {

      const card = createBookCard(book);

      card.dataset.databaseBook = "true";

      myBooksGrid.appendChild(card);

      attachHeartAction(
        card.querySelector(".heart-btn"),
        card.dataset.bookKey
      );

    });

    document.getElementById("myBooksEmpty").classList.toggle(
      "hidden",
      myBooks.length > 0
    );

    document.getElementById("statBooks").textContent =
      String(myBooks.length).padStart(2, "0");

    filterBooks();

    renderWishlist();

    updateSavedCount();

    await loadExchangeRequests();

    await loadCredits();

  } catch (error) {

    console.error("Book loading error:", error);

    showToast("Could not load books from the server.");

  }
}

// --------------------------------------------------
// ADD BOOK TO MYSQL
// --------------------------------------------------

// --------------------------------------------------
// ADD BOOK TO MYSQL WITH CAMERA PHOTO
// --------------------------------------------------

const addBookForm = document.getElementById("addBookForm");
const bookCategorySelect = document.getElementById("bookCategory");
const customGenreGroup = document.getElementById("customGenreGroup");
const customGenreInput = document.getElementById("customGenre");

bookCategorySelect.addEventListener("change", () => {
  const isOther = bookCategorySelect.value === "Others";

  customGenreGroup.classList.toggle("hidden", !isOther);
  customGenreInput.required = isOther;

  if (!isOther) {
    customGenreInput.value = "";
  }
});
addBookForm.addEventListener("submit", async event => {

  event.preventDefault();

  if (!loggedInUser) {
    showToast("Please log in before sharing a book.");

    addDialog.close();
    loginDialog.showModal();

    return;
  }

  // Require a selected book photo
const capturedPhoto = window.bookLoopCapturedPhoto;

if (!capturedPhoto) {
    showToast("Please take a photo or select one from your gallery.");
    cameraStatus.textContent =
        "Please select and confirm your book photo first.";
    return;
}

  const formData = new FormData(addBookForm);

  const conditionMap = {
    "Like new": "New",
    "Good": "Good",
    "Well read": "Fair"
  };

  // Create FormData for sending both text and image
  const uploadData = new FormData();

  uploadData.append("user_id", loggedInUser.user_id);
  uploadData.append("title", formData.get("title").trim());
  uploadData.append("author", formData.get("author").trim());

  const selectedCategory = formData.get("category");

const category = selectedCategory === "Others"
  ? (formData.get("custom_genre") || "").trim()
  : selectedCategory;

if (!category) {
  showToast("Please enter your custom genre.");
  return;
}

uploadData.append("category", category);

  uploadData.append(
    "book_condition",
    conditionMap[formData.get("condition")] || "Good"
  );

  uploadData.append(
    "description",
    (formData.get("description") || "").trim()
  );

  // Attach the camera photo
  uploadData.append(
    "book_image",
    capturedPhoto,
    window.bookLoopPhotoFilename || "book.jpg"
);

  const submitButton = addBookForm.querySelector(
    'button[type="submit"]'
  );

  const originalButtonText = submitButton.innerHTML;

  submitButton.disabled = true;
  submitButton.textContent = "Uploading book...";

  try {

    const response = await fetch(
  `${API_URL}/api/books`,
  {
    method: "POST",
    credentials: "include",
    headers: {
      "X-CSRF-Token": csrfToken
    },
    body: uploadData
  }
);

    const result = await response.json();

    if (!response.ok) {
      showToast(result.error || "Could not add book.");
      return;
    }

    // Clear the captured photo after successful upload
    window.bookLoopCapturedPhoto = null;
    capturedBookPhoto = null;
    window.bookLoopPhotoFilename = null;
    galleryPhotoInput.value = "";

    photoPreview.removeAttribute("src");

    usePhotoBtn.textContent = "Use This Photo";
    usePhotoBtn.disabled = false;

    // Reset the form and close the dialog
    addBookForm.reset();
    addDialog.close();

    showToast("Your book and photo have been added successfully!");

    // Refresh Explore Books and My Shelf
    await loadBooks();

    openShelfTab("my-books");

  } catch (error) {

    console.error("Add book error:", error);

    showToast("Unable to connect to the server.");

  } finally {

    submitButton.disabled = false;
    submitButton.innerHTML = originalButtonText;

  }

});

// --------------------------------------------------
// INITIAL PAGE LOAD
// --------------------------------------------------

async function initializeBookLoop() {

  // First verify the backend login session
  await restoreSession();

  // Load the correct user's wishlist
  loadWishlistForCurrentUser();

  updateAuthUI();
  updateSavedCount();
  updateRequestCount();

  // Load books and dashboard information
  await loadBooks();

  // Load notifications only for authenticated users
  if (loggedInUser) {
    await fetchNotifications();
  }
}

initializeBookLoop();

// ==========================================
// BOOKLOOP - LAPTOP CAMERA FEATURE
// ==========================================

const cameraVideo = document.getElementById("cameraVideo");
const cameraCanvas = document.getElementById("cameraCanvas");

const cameraPlaceholder = document.getElementById("cameraPlaceholder");
const cameraContainer = document.getElementById("cameraContainer");
const photoPreviewContainer = document.getElementById("photoPreviewContainer");

const photoPreview = document.getElementById("photoPreview");
const cameraStatus = document.getElementById("cameraStatus");

const openCameraBtn = document.getElementById("openCameraBtn");
const capturePhotoBtn = document.getElementById("capturePhotoBtn");
const closeCameraBtn = document.getElementById("closeCameraBtn");
const retakePhotoBtn = document.getElementById("retakePhotoBtn");
const usePhotoBtn = document.getElementById("usePhotoBtn");
const chooseGalleryBtn = document.getElementById("chooseGalleryBtn");
const galleryPhotoInput = document.getElementById("galleryPhotoInput");
let bookCameraStream = null;
let capturedBookPhoto = null;

// This will be used later when connecting Flask.
window.bookLoopCapturedPhoto = null;


// OPEN LAPTOP CAMERA
async function openBookCamera() {

    try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            throw new Error("Camera access is not supported. Please use localhost or HTTPS.");
        }

        cameraStatus.textContent = "Requesting camera permission...";

        bookCameraStream = await navigator.mediaDevices.getUserMedia({
            video: {
                facingMode: {ideal:"environment"}
            },
            audio: false
        });

        cameraVideo.srcObject = bookCameraStream;
        await cameraVideo.play();

        cameraPlaceholder.classList.add("hidden");
        photoPreviewContainer.classList.add("hidden");
        cameraContainer.classList.remove("hidden");

        cameraStatus.textContent = "Position your book clearly in front of the camera.";

    } catch (error) {

        console.error("Camera error:", error);

        cameraStatus.textContent =
            error.name === "NotAllowedError"
                ? "Camera permission denied. Please allow camera access in your browser."
                : error.message || "Unable to access your camera.";

    }
}


// CAPTURE BOOK PHOTO
function captureBookPhoto() {

    if (!bookCameraStream) {
        cameraStatus.textContent = "Please open the camera first.";
        return;
    }

    const width = cameraVideo.videoWidth;
    const height = cameraVideo.videoHeight;

    if (!width || !height) {
        cameraStatus.textContent = "Camera is not ready. Please try again.";
        return;
    }

    cameraCanvas.width = width;
    cameraCanvas.height = height;

    const context = cameraCanvas.getContext("2d");

    context.drawImage(cameraVideo, 0, 0, width, height);

    cameraCanvas.toBlob(function(blob) {

        if (!blob) {
            cameraStatus.textContent = "Could not capture photo. Please try again.";
            return;
        }

        capturedBookPhoto = blob;

        const previewURL = URL.createObjectURL(blob);

        photoPreview.src = previewURL;

        stopBookCamera();

        cameraContainer.classList.add("hidden");
        photoPreviewContainer.classList.remove("hidden");

        cameraStatus.textContent = "Check your book photo before using it.";

    }, "image/jpeg", 0.9);
}


// STOP CAMERA
function stopBookCamera() {

    if (bookCameraStream) {

        bookCameraStream.getTracks().forEach(track => track.stop());

        bookCameraStream = null;
    }

    cameraVideo.srcObject = null;
}


// CLOSE CAMERA
function closeBookCamera() {

    stopBookCamera();

    cameraContainer.classList.add("hidden");
    photoPreviewContainer.classList.add("hidden");
    cameraPlaceholder.classList.remove("hidden");

    cameraStatus.textContent = "You can open the camera whenever you're ready.";
}


// RETAKE PHOTO
function retakeBookPhoto() {

    capturedBookPhoto = null;
    window.bookLoopCapturedPhoto = null;

    photoPreview.removeAttribute("src");

    photoPreviewContainer.classList.add("hidden");

    openBookCamera();
}


// USE CAPTURED PHOTO
function useBookPhoto() {

    if (!capturedBookPhoto) {
        cameraStatus.textContent = "Please capture a photo first.";
        return;
    }

    window.bookLoopCapturedPhoto = capturedBookPhoto;

    cameraStatus.textContent = "Photo selected successfully! You can now add your book.";

    usePhotoBtn.textContent = "Photo Selected ✓";
    usePhotoBtn.disabled = true;
}


// BUTTON EVENTS
if (openCameraBtn) {
    openCameraBtn.addEventListener("click", openBookCamera);
}

if (capturePhotoBtn) {
    capturePhotoBtn.addEventListener("click", captureBookPhoto);
}

if (closeCameraBtn) {
    closeCameraBtn.addEventListener("click", closeBookCamera);
}

if (retakePhotoBtn) {
    retakePhotoBtn.addEventListener("click", retakeBookPhoto);
}

if (usePhotoBtn) {
    usePhotoBtn.addEventListener("click", useBookPhoto);
}
if (chooseGalleryBtn) {
    chooseGalleryBtn.addEventListener("click", function () {
        galleryPhotoInput.click();
    });
}

if (galleryPhotoInput) {
    galleryPhotoInput.addEventListener(
        "change",
        selectGalleryPhoto
    );
}

// SELECT PHOTO FROM GALLERY
function selectGalleryPhoto(event) {

    const file = event.target.files[0];

    if (!file) return;

    const allowedTypes = [
        "image/jpeg",
        "image/png",
        "image/webp"
    ];

    if (!allowedTypes.includes(file.type)) {
        cameraStatus.textContent =
            "Please select a JPG, PNG or WEBP image.";

        galleryPhotoInput.value = "";
        return;
    }

    // Store the selected image
    capturedBookPhoto = file;

    // Keep the image filename for Flask upload
    window.bookLoopPhotoFilename = file.name;

    // Show image preview
    const previewURL = URL.createObjectURL(file);

    photoPreview.src = previewURL;

    stopBookCamera();

    cameraPlaceholder.classList.add("hidden");
    cameraContainer.classList.add("hidden");
    photoPreviewContainer.classList.remove("hidden");

    // Allow the user to confirm the selected photo
    usePhotoBtn.textContent = "Use This Photo";
    usePhotoBtn.disabled = false;

    cameraStatus.textContent =
        "Gallery photo selected! Check the preview before continuing.";
}

// STOP CAMERA WHEN ADD BOOK POPUP CLOSES
const addBookDialog = document.getElementById("addDialog");

if (addBookDialog) {
    addBookDialog.addEventListener("close", stopBookCamera);
}


// OPEN REVIEW FORM
document.addEventListener("click", event => {

  const button = event.target.closest(".review-exchange-btn");
  if (!button) return;

  console.log("REVIEW BUTTON CLICKED!");

  const requestId = button.dataset.requestId;
  const hasBook = button.dataset.hasBook === "true";

  const existingModal = document.getElementById("reviewModal");
  if (existingModal) existingModal.remove();

  const modal = document.createElement("div");
  modal.id = "reviewModal";

  modal.style.cssText = `
    position: fixed;
    inset: 0;
    background: rgba(0,0,0,0.6);
    display: flex;
    justify-content: center;
    align-items: center;
    z-index: 9999;
    padding: 20px;
  `;

  modal.innerHTML = `
    <div style="
      background: #FFFCF6;
      color: #342C25;
      padding: 25px;
      border-radius: 15px;
      width: 100%;
      max-width: 450px;
      max-height: 90vh;
      overflow-y: auto;
    ">

      <h2 style="margin-top:0;">Share Your Experience</h2>

      <form id="reviewForm">

        <h3>Rate the person</h3>

        <label>User Rating</label>
        <select id="userRating" required style="width:100%;padding:10px;margin:8px 0 15px;">
          <option value="">Select rating</option>
          <option value="5">5 - Excellent</option>
          <option value="4">4 - Very Good</option>
          <option value="3">3 - Good</option>
          <option value="2">2 - Fair</option>
          <option value="1">1 - Poor</option>
        </select>

        <label>Your experience with this user</label>
        <textarea id="userComment"
          placeholder="Share your experience..."
          required
          style="width:100%;padding:10px;margin:8px 0 15px;"
          rows="3"></textarea>

        ${
          hasBook
            ? `
              <hr>
              <h3>Rate the book</h3>

              <label>Book Rating</label>
              <select id="bookRating" required style="width:100%;padding:10px;margin:8px 0 15px;">
                <option value="">Select rating</option>
                <option value="5">5 - Excellent</option>
                <option value="4">4 - Very Good</option>
                <option value="3">3 - Good</option>
                <option value="2">2 - Fair</option>
                <option value="1">1 - Poor</option>
              </select>

              <label>Your book review</label>
              <textarea id="bookComment"
                placeholder="Describe the book's condition..."
                required
                style="width:100%;padding:10px;margin:8px 0 15px;"
                rows="3"></textarea>
            `
            : ""
        }

        <p id="reviewError" style="color:#B00020;"></p>

        <button type="submit" class="review-submit-btn">
          Submit Review
        </button>

        <button type="button" id="closeReviewModal"
          class="btn btn-outline">
          Cancel
        </button>

      </form>
    </div>
  `;

  document.body.appendChild(modal);

  document.getElementById("closeReviewModal").addEventListener("click", () => {
    modal.remove();
  });

  
document.getElementById("reviewForm").addEventListener("submit", async e => {

  e.preventDefault();

  const errorElement = document.getElementById("reviewError");

  if (!loggedInUser || !csrfToken) {
    errorElement.textContent = "Please log in again to submit your review.";
    return;
  }

  const data = {
    request_id: Number(requestId),
    rating: Number(document.getElementById("userRating").value),
    comment: document.getElementById("userComment").value.trim()
  };

  if (hasBook) {
    data.book_rating = Number(document.getElementById("bookRating").value);
    data.book_comment = document.getElementById("bookComment").value.trim();
  }

  try {

    const response = await fetch(`${API_URL}/api/reviews`, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken
      },
      body: JSON.stringify(data)
    });

    const result = await response.json();

    if (!response.ok) {
      errorElement.textContent =
        result.error || "Unable to submit review.";
      return;
    }

    showToast("Your review has been submitted successfully!");
    modal.remove();
    await loadExchangeRequests();

  } catch (error) {
    console.error("Review submission error:", error);
    errorElement.textContent = "Unable to connect to the server.";
  }

});
});

// ==================================================
// VIEW BOOK AND EXCHANGER REVIEWS
// ==================================================


const reviewViewDialog = document.getElementById("reviewViewDialog");
const reviewViewTitle = document.getElementById("reviewViewTitle");
const reviewViewSummary = document.getElementById("reviewViewSummary");
const reviewViewList = document.getElementById("reviewViewList");

async function openReviewViewer(type, id, name) {

  reviewViewTitle.textContent =
    type === "book"
      ? "Book Reviews"
      : "Exchanger Reviews";

  reviewViewSummary.innerHTML = "<span>Loading reviews...</span>";
  reviewViewList.innerHTML =
    '<p class="empty-state">Loading reviews...</p>';

  reviewViewDialog.showModal();

  try {

    const endpoint =
      type === "book"
        ? `${API_URL}/api/reviews/book/${id}`
        : `${API_URL}/api/reviews/user/${id}`;

    const response = await fetch(endpoint);

    if (!response.ok) {
      throw new Error("Unable to load reviews");
    }

    const data = await response.json();

    reviewViewSummary.innerHTML = `
      <strong>★ ${Number(data.average_rating).toFixed(1)}</strong>
      <span>${data.total_reviews} review(s)</span>
    `;

    if (!data.reviews || data.reviews.length === 0) {

      reviewViewList.innerHTML = `
        <p class="empty-state">No reviews yet.</p>
      `;

      return;
    }

    reviewViewList.innerHTML = data.reviews.map(review => `
      <div class="review-view-item">

        <div class="review-view-item-heading">
          <strong>${escapeHTML(review.reviewer_name || "BookLoop member")}</strong>
          <span>★ ${Number(review.rating).toFixed(1)}</span>
        </div>

        <p>${escapeHTML(review.comment || "No written comment.")}</p>

        <small>
          ${review.created_at
            ? new Date(review.created_at).toLocaleDateString("en-IN")
            : ""}
        </small>

      </div>
    `).join("");

  } catch (error) {

    console.error("Review viewer error:", error);

    reviewViewSummary.innerHTML = "";
    reviewViewList.innerHTML = `
      <p class="empty-state">Unable to load reviews. Please try again.</p>
    `;
  }
}


// OPEN REVIEWS WHEN A RATING IS CLICKED
document.addEventListener("click", function(event) {

  const bookRating = event.target.closest("[data-book-rating]");

  if (bookRating) {
    openReviewViewer(
      "book",
      bookRating.dataset.bookRating,
      "Book Reviews"
    );
    return;
  }

  const ownerRating = event.target.closest("[data-owner-rating]");

  if (ownerRating) {
    openReviewViewer(
      "user",
      ownerRating.dataset.ownerRating,
      "Exchanger Reviews"
    );
  }

});


// Close review viewer
document.getElementById("closeReviewViewBtn")
  .addEventListener("click", () => {
    reviewViewDialog.close();
  });

reviewViewDialog.addEventListener("click", (event) => {
  if (event.target === reviewViewDialog) {
    reviewViewDialog.close();
  }
});


// =====================================
// INITIALIZE LIVE DELIVERY MAP
// =====================================

const deliveryMaps = {};

const deliveryMarkers = {};

const gpsWatchIds = {};

const gpsPollingIntervals = {};

// =====================================
// CREATE LIVE DELIVERY MAP
// =====================================

function initializeDeliveryMap(deliveryId) {

    const mapElement = document.getElementById(
        `delivery-map-${deliveryId}`
    );

    const statusElement = document.getElementById(
        `gps-status-${deliveryId}`
    );

    if (!mapElement || !statusElement) {
        return;
    }

    // Reuse an existing map if available
    if (deliveryMaps[deliveryId]) {
        deliveryMaps[deliveryId].invalidateSize();
        return;
    }

    // Check whether Leaflet is loaded
    if (typeof L === "undefined") {
        console.error("Leaflet library is not loaded.");
        statusElement.textContent =
            "Map could not load. Please refresh the page.";
        return;
    }

    // Create map centered on India
    const map = L.map(mapElement).setView(
        [20.5937, 78.9629],
        5
    );

    // Add OpenStreetMap tiles
    L.tileLayer(
        "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
        {
            attribution: "&copy; OpenStreetMap contributors",
            maxZoom: 19
        }
    ).addTo(map);

    deliveryMaps[deliveryId] = map;

    statusElement.textContent =
        "Map ready. Waiting for courier GPS location...";
}

function startDeliveryGPS(deliveryId) {

    if (!navigator.geolocation) {
        alert("GPS is not supported by this browser.");
        return;
    }

    if (gpsWatchIds[deliveryId] !== undefined) {
        return;
    }

    const statusElement = document.getElementById(
        `gps-status-${deliveryId}`
    );

    if (statusElement) {
        statusElement.textContent =
            "Requesting GPS permission...";
    }

    const watchId = navigator.geolocation.watchPosition(

        async function (position) {

            const latitude = position.coords.latitude;
            const longitude = position.coords.longitude;

            try {

                const response = await fetch(
                    `${API_URL}/api/deliveries/${deliveryId}/gps`,
                    {
                        method: "POST",
                        credentials: "include",
                        headers: {
                            "Content-Type": "application/json"
                        },
                        body: JSON.stringify({
                            latitude: latitude,
                            longitude: longitude
                        })
                    }
                );

                const result = await response.json();

                if (!response.ok) {
                    throw new Error(
                        result.error || "GPS update failed."
                    );
                }

                if (statusElement) {
                    statusElement.textContent =
                        "GPS sharing active. Last update: " +
                        new Date().toLocaleTimeString();
                }

                updateDeliveryMap(
                    deliveryId,
                    latitude,
                    longitude
                );

            } catch (error) {

                console.error("GPS upload error:", error);

                if (statusElement) {
                    statusElement.textContent =
                        "Unable to upload GPS location.";
                }

            }

        },

        function (error) {

            console.error("GPS error:", error);

            if (statusElement) {
                statusElement.textContent =
                    "GPS error: " + error.message;
            }

            if (error.code === 1 || error.code === 2) {
                navigator.geolocation.clearWatch(watchId);
                delete gpsWatchIds[deliveryId];
            }

        },

        {
            enableHighAccuracy: true,
            maximumAge: 5000,
            timeout: 15000
        }

    );

    gpsWatchIds[deliveryId] = watchId;
}



function updateDeliveryMap(deliveryId, latitude, longitude) {

    const map = deliveryMaps[deliveryId];

    const statusElement = document.getElementById(
        `gps-status-${deliveryId}`
    );

    if (!map) {
        console.error("Delivery map not initialized.");
        return;
    }

    // Validate GPS coordinates
    if (
        !Number.isFinite(Number(latitude)) ||
        !Number.isFinite(Number(longitude))
    ) {
        console.error("Invalid GPS coordinates.");
        return;
    }

    const currentPosition = [
        Number(latitude),
        Number(longitude)
    ];

    // First GPS location
    if (!deliveryMarkers[deliveryId]) {

        deliveryMarkers[deliveryId] = L.marker(
            currentPosition
        ).addTo(map);

        deliveryMarkers[deliveryId].bindPopup(
            "Current Courier Location"
        );

        // Zoom into the courier's first location
        map.setView(currentPosition, 15, {
            animate: true
        });

    } else {

        // Update existing marker
        deliveryMarkers[deliveryId].setLatLng(
            currentPosition
        );

        // Smoothly move the map without changing zoom
        map.panTo(currentPosition, {
            animate: true,
            duration: 0.8
        });

    }

    if (statusElement) {
        statusElement.textContent =
            "Courier location updated: " +
            new Date().toLocaleTimeString();
    }
}


async function refreshDeliveryGPS(deliveryId) {

    const statusElement = document.getElementById(
        `gps-status-${deliveryId}`
    );

    try {

        const response = await fetch(
            `${API_URL}/api/deliveries/${deliveryId}/gps`,
            {
                method: "GET",
                credentials: "include"
            }
        );

        const result = await response.json();

        if (!response.ok) {
            throw new Error(
                result.error || "Unable to retrieve GPS location."
            );
        }

        if (
            result.latitude !== null &&
            result.longitude !== null
        ) {

            updateDeliveryMap(
                deliveryId,
                result.latitude,
                result.longitude
            );

            if (statusElement) {
                statusElement.textContent =
                    result.gps_sharing_active
                        ? "Courier GPS sharing is active."
                        : "Showing last known courier location. GPS sharing is stopped.";
            }

        } else {

            if (statusElement) {
                statusElement.textContent =
                    "Waiting for the courier to share GPS location...";
            }

        }

    } catch (error) {

        console.error("GPS retrieval error:", error);

        if (statusElement) {
            statusElement.textContent =
                "Unable to retrieve courier location.";
        }

    }
}


function startDeliveryGPSPolling(deliveryId) {

    if (gpsPollingIntervals[deliveryId]) {
        return;
    }

    // Retrieve the current location immediately
    refreshDeliveryGPS(deliveryId);

    // Refresh every 5 seconds
    gpsPollingIntervals[deliveryId] = setInterval(() => {
        refreshDeliveryGPS(deliveryId);
    }, 5000);
}


async function stopDeliveryGPS(deliveryId) {

    const statusElement = document.getElementById(
        `gps-status-${deliveryId}`
    );

    const watchId = gpsWatchIds[deliveryId];

    // Stop browser GPS tracking
    if (watchId !== undefined) {
        navigator.geolocation.clearWatch(watchId);
        delete gpsWatchIds[deliveryId];
    }

    try {

        const response = await fetch(
            `${API_URL}/api/deliveries/${deliveryId}/gps/stop`,
            {
                method: "POST",
                credentials: "include"
            }
        );

        const result = await response.json();

        if (!response.ok) {
            throw new Error(
                result.error || "Unable to stop GPS sharing."
            );
        }

        if (statusElement) {
            statusElement.textContent =
                "GPS sharing stopped successfully.";
        }

        alert("GPS sharing stopped successfully.");

    } catch (error) {

        console.error("Stop GPS error:", error);

        if (statusElement) {
            statusElement.textContent =
                "Unable to stop GPS sharing. Please try again.";
        }

        alert(error.message);

    }
}

