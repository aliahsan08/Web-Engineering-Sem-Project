/**
 * Hearth Cooking Assistant - App Logic
 */

// Force clear any old local storage items to prevent data corruption or sandbox issues
try {
    localStorage.removeItem("hearth_supabase_url");
    localStorage.removeItem("hearth_supabase_key");
    localStorage.clear();
} catch (storageErr) {
    console.warn("localStorage is disabled or sandboxed in this browser context:", storageErr);
}

// Supabase Configuration
// Paste your Supabase project API details here if you want to deploy pre-configured.
// If left blank, you will be prompted to enter them in a connection setup card on startup.
const SUPABASE_URL = "https://qbggokyunloodftrtcbr.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_vp28Zd53Wy1j6C30L3FpaQ__OysKzAw";


// 2. STATE OBJECTS
const HearthState = {
    inventory: [],
    history: [],
    profile: {
        name: "",
        email: "",
        age: "",
        country: ""
    },
    currentUserDbId: null,
    currentRecommendedRecipe: null,

    // Initialize state from database connection
    async init() {
        const initialized = initSupabase();
        if (initialized) {
            listenToAuthChanges();
        }
    }
};

// 3. TOAST NOTIFICATION UTILITY
function showToast(message, type = "info") {
    const container = document.getElementById("toast-container");
    if (!container) return;

    // Create elements
    const toast = document.createElement("div");
    toast.className = `toast toast-${type}`;

    // Choose icon
    let iconName = "info";
    if (type === "success") iconName = "check-circle";
    if (type === "danger") iconName = "alert-triangle";
    if (type === "info") iconName = "flame";

    toast.innerHTML = `
        <i data-lucide="${iconName}"></i>
        <div class="toast-message">${message}</div>
    `;

    container.appendChild(toast);
    lucide.createIcons();

    // Auto-destroy after 3.2 seconds
    setTimeout(() => {
        toast.style.opacity = "0";
        toast.style.transform = "translateX(50px) scale(0.9)";
        setTimeout(() => {
            toast.remove();
        }, 300);
    }, 3200);
}

// 4. INGREDIENTS CLEANER UTILITY (normalize inputs)
function cleanIngredientString(str) {
    return str.toLowerCase()
        .trim()
        .replace(/s$/, "") // Simple singularization
        .replace(/[^a-zA-Z\s]/g, ""); // strip numbers and symbols
}

// 5. APP CONTROLLERS
document.addEventListener("DOMContentLoaded", () => {
    // Disable background scrolling on startup when auth overlay is visible
    document.body.classList.add("auth-open");

    // Initialize State
    HearthState.init();

    // Load icons
    lucide.createIcons();

    // Set Welcome Greeting
    setCozyGreeting();

    // TAB SWITCHER LOGIC
    const tabs = document.querySelectorAll(".nav-tab");
    tabs.forEach(tab => {
        tab.addEventListener("click", () => {
            const targetTab = tab.getAttribute("data-tab");
            switchTab(targetTab);
        });
    });

    // Logo click goes back to Home
    document.getElementById("logo-button").addEventListener("click", () => {
        switchTab("home");
    });

    // Avatar navigation click goes to Profile
    const avatarNavBtn = document.getElementById("avatar-nav-btn");
    if (avatarNavBtn) {
        avatarNavBtn.addEventListener("click", () => {
            switchTab("profile");
        });
    }

    // --- SUPABASE CONFIG CONTROLS ---
    const setupForm = document.getElementById("setup-form");
    if (setupForm) {
        setupForm.addEventListener("submit", (e) => {
            e.preventDefault();
            const url = document.getElementById("setup-url").value.trim();
            const key = document.getElementById("setup-key").value.trim();

            if (url && key) {
                window.SUPABASE_URL_OVERRIDE = url;
                window.SUPABASE_KEY_OVERRIDE = key;
                showToast("Supabase credentials saved in memory", "success");
                if (initSupabase()) {
                    listenToAuthChanges();
                }
            }
        });
    }

    // --- AUTH FORMS CONTROLS ---
    const loginTabBtn = document.getElementById("auth-tab-login");
    const signupTabBtn = document.getElementById("auth-tab-signup");

    if (loginTabBtn) loginTabBtn.addEventListener("click", () => switchAuthForm("login"));
    if (signupTabBtn) signupTabBtn.addEventListener("click", () => switchAuthForm("signup"));

    const loginForm = document.getElementById("login-form");
    if (loginForm) {
        loginForm.addEventListener("submit", async (e) => {
            e.preventDefault();
            const email = document.getElementById("login-email").value.trim();
            const password = document.getElementById("login-password").value;
            await handleLogin(email, password);
        });
    }

    const signupForm = document.getElementById("signup-form");
    if (signupForm) {
        signupForm.addEventListener("submit", async (e) => {
            e.preventDefault();
            const name = document.getElementById("signup-name").value.trim();
            const email = document.getElementById("signup-email").value.trim();
            const password = document.getElementById("signup-password").value;
            const age = parseInt(document.getElementById("signup-age").value) || 28;
            const country = document.getElementById("signup-country").value.trim();
            await handleSignup(email, password, name, age, country);
        });
    }

    // Logout action handlers
    const logoutNavBtn = document.getElementById("logout-nav-btn");
    if (logoutNavBtn) logoutNavBtn.addEventListener("click", handleLogout);

    const logoutProfileBtn = document.getElementById("logout-profile-btn");
    if (logoutProfileBtn) logoutProfileBtn.addEventListener("click", handleLogout);

});


/* ==========================================
   HEARTH INTERFACE VIEW ACTIONS
   ========================================== */

// Switch tab views smoothly
function switchTab(tabName) {
    // Deactivate all nav tabs and sections
    const tabs = document.querySelectorAll(".nav-tab");
    const contents = document.querySelectorAll(".tab-content");

    tabs.forEach(t => t.classList.remove("active"));
    contents.forEach(c => {
        c.classList.remove("active");
        c.style.display = "none";
    });

    // Activate selected
    const activeTab = document.querySelector(`.nav-tab[data-tab="${tabName}"]`);
    const activeContent = document.getElementById(`tab-content-${tabName}`);

    if (activeTab && activeContent) {
        activeTab.classList.add("active");
        activeContent.style.display = "block";

        // Force styling layout flow
        setTimeout(() => {
            activeContent.classList.add("active");
        }, 20);
    }

    // Sync states if needed on tab click
    if (tabName === "profile") {
        syncProfileFormAndStats();
    }
}

// Set dynamic cozy welcome header greeting
function setCozyGreeting() {
    const greetingSpan = document.getElementById("hero-greeting-time");
    if (!greetingSpan) return;

    const hour = new Date().getHours();
    let message = "Good evening, Chef";
    if (hour < 5) message = "Simmering late night snacks?";
    else if (hour < 12) message = "Good morning, Chef";
    else if (hour < 17) message = "Good afternoon, Chef";

    greetingSpan.textContent = message;
}

// Sync profile inputs and stats dashboard
function syncProfileFormAndStats() {
    const statsCooked = document.getElementById("stat-cooked-count");
    const statsCountry = document.getElementById("stat-profile-country");
    const statsPantry = document.getElementById("stat-pantry-count");

    const profileNameHeader = document.getElementById("profile-name-text");
    const navUsernameSpan = document.getElementById("nav-username-span");

    // Profile left dashboard details
    if (statsCooked) statsCooked.textContent = HearthState.history.length;
    if (statsPantry) statsPantry.textContent = HearthState.inventory.length;
    if (statsCountry) statsCountry.textContent = HearthState.profile.country || "--";
    if (profileNameHeader) profileNameHeader.textContent = HearthState.profile.name;
    if (navUsernameSpan) navUsernameSpan.textContent = HearthState.profile.name.split(" ")[0];

    // Form syncs
    const nameInput = document.getElementById("profile-name-input");
    const emailInput = document.getElementById("profile-email-input");
    const ageInput = document.getElementById("profile-age-input");
    const countryInput = document.getElementById("profile-country-input");

    if (nameInput) nameInput.value = HearthState.profile.name || "";
    if (emailInput) emailInput.value = HearthState.profile.email || "";
    if (ageInput) ageInput.value = HearthState.profile.age || 28;
    if (countryInput) countryInput.value = HearthState.profile.country || "";
}

/* ==========================================
   SUPABASE INTEGRATION LOGIC & OPERATIONS
   ========================================== */

let supabaseClient = null;

// Initialize Supabase Client
function initSupabase() {
    const url = SUPABASE_URL || window.SUPABASE_URL_OVERRIDE;
    const key = SUPABASE_PUBLISHABLE_KEY || window.SUPABASE_KEY_OVERRIDE;

    if (!url || !key) {
        showSetupCard();
        return false;
    }

    try {
        // Initialize the global supabase client from CDN
        supabaseClient = window.supabase.createClient(url, key);
        return true;
    } catch (e) {
        console.error("Failed to initialize Supabase:", e);
        showSetupCard("Could not connect to Supabase. Check URL and Key.");
        return false;
    }
}

// Show credentials connection card
function showSetupCard(errorMsg = "") {
    document.getElementById("auth-overlay").style.display = "flex";
    document.body.classList.add("auth-open");
    document.getElementById("setup-card").style.display = "block";
    document.getElementById("auth-card").style.display = "none";
    if (errorMsg) {
        showToast(errorMsg, "danger");
    }
}

// Show auth (login/signup) card
function showAuthCard() {
    document.getElementById("auth-overlay").style.display = "flex";
    document.body.classList.add("auth-open");
    document.getElementById("setup-card").style.display = "none";
    document.getElementById("auth-card").style.display = "block";

    // Clear all form fields so no stale email/password remains after logout
    document.getElementById("login-email").value = "";
    document.getElementById("login-password").value = "";
    document.getElementById("signup-email").value = "";
    document.getElementById("signup-password").value = "";

    switchAuthForm("login");
}

// Hide full-screen overlay
function hideAuthOverlay() {
    document.getElementById("auth-overlay").style.display = "none";
    document.body.classList.remove("auth-open");
}

// Switch between Log In and Sign Up tabs
function switchAuthForm(type) {
    const loginForm = document.getElementById("login-form");
    const signupForm = document.getElementById("signup-form");
    const loginTabBtn = document.getElementById("auth-tab-login");
    const signupTabBtn = document.getElementById("auth-tab-signup");
    const errorAlert = document.getElementById("auth-error-msg");

    errorAlert.style.display = "none";

    if (type === "login") {
        loginForm.style.display = "flex";
        signupForm.style.display = "none";
        loginTabBtn.classList.add("active");
        signupTabBtn.classList.remove("active");
    } else {
        loginForm.style.display = "none";
        signupForm.style.display = "flex";
        loginTabBtn.classList.remove("active");
        signupTabBtn.classList.add("active");
    }
}

// Rate Limiting Login Attempts (10 attempts per minute limit to prevent brute force)
let loginAttempts = [];

// Handle Login Form Submission
async function handleLogin(email, password) {
    const now = Date.now();
    // Filter attempts in the last 60 seconds
    loginAttempts = loginAttempts.filter(t => now - t < 60000);
    if (loginAttempts.length >= 10) {
        showToast("Too many login attempts. Please wait a minute before trying again.", "danger");
        return;
    }
    loginAttempts.push(now);

    const errorAlert = document.getElementById("auth-error-msg");
    const errorText = document.getElementById("auth-error-text");
    errorAlert.style.display = "none";

    const submitBtn = document.querySelector("#login-form .auth-submit-btn");
    const originalBtnText = submitBtn.innerHTML;
    submitBtn.disabled = true;
    submitBtn.innerHTML = `<i data-lucide="loader" class="animate-spin" style="width:16px; height:16px;"></i> <span>Logging in...</span>`;
    lucide.createIcons();

    try {
        const { error } = await supabaseClient.auth.signInWithPassword({ email, password });
        if (error) throw error;

        showToast("Welcome back!", "success");
    } catch (err) {
        console.error("Login error:", err);
        errorText.textContent = err.message || "Failed to log in.";
        errorAlert.style.display = "flex";
        showToast("Login failed", "danger");
    } finally {
        submitBtn.disabled = false;
        submitBtn.innerHTML = originalBtnText;
        lucide.createIcons();
    }
}

// Handle Signup Form Submission
async function handleSignup(email, password, name, age, country) {
    const errorAlert = document.getElementById("auth-error-msg");
    const errorText = document.getElementById("auth-error-text");
    errorAlert.style.display = "none";

    const submitBtn = document.querySelector("#signup-form .auth-submit-btn");
    const originalBtnText = submitBtn.innerHTML;
    submitBtn.disabled = true;
    submitBtn.innerHTML = `<i data-lucide="loader" class="animate-spin" style="width:16px; height:16px;"></i> <span>Creating account...</span>`;
    lucide.createIcons();

    try {
        const { data: authData, error: authError } = await supabaseClient.auth.signUp({
            email,
            password,
            options: {
                data: {
                    name: name,
                    age: age,
                    country: country
                }
            }
        });
        if (authError) throw authError;

        const authUser = authData.user;
        if (!authUser) throw new Error("No user returned from signup.");

        // Wait 1500ms for loadUserData (triggered by onAuthStateChange) to complete profile insertion and UI sync
        await new Promise(r => setTimeout(r, 6000));

        showToast("Welcome to Hearth!", "success");
    } catch (err) {
        console.error("Signup error:", err);
        errorText.textContent = err.message || "Failed to sign up.";
        errorAlert.style.display = "flex";
        showToast("Signup failed", "danger");
    } finally {
        submitBtn.disabled = false;
        submitBtn.innerHTML = originalBtnText;
        lucide.createIcons();
    }
}

// Show custom cozy confirmation dialog instead of browser native confirm
function showCozyConfirm(title, message, onConfirm) {
    const modal = document.getElementById("confirm-modal");
    const titleEl = document.getElementById("confirm-title");
    const msgEl = document.getElementById("confirm-message");
    const okBtn = document.getElementById("confirm-ok-btn");
    const cancelBtn = document.getElementById("confirm-cancel-btn");

    if (!modal || !titleEl || !msgEl || !okBtn || !cancelBtn) return;

    titleEl.textContent = title;
    msgEl.textContent = message;

    // Clear previous event listeners by cloning buttons
    const newOkBtn = okBtn.cloneNode(true);
    const newCancelBtn = cancelBtn.cloneNode(true);
    okBtn.parentNode.replaceChild(newOkBtn, okBtn);
    cancelBtn.parentNode.replaceChild(newCancelBtn, cancelBtn);

    // Show modal
    modal.style.display = "flex";
    lucide.createIcons();

    newOkBtn.addEventListener("click", () => {
        modal.style.display = "none";
        onConfirm();
    });

    newCancelBtn.addEventListener("click", () => {
        modal.style.display = "none";
    });

    // Also close on overlay click
    modal.onclick = (e) => {
        if (e.target === modal) {
            modal.style.display = "none";
        }
    };
}

// Handle Logout Action
async function handleLogout() {
    showCozyConfirm("Sign Out", "Are you sure you want to sign out from Hearth?", async () => {
        try {
            await supabaseClient.auth.signOut();
            showToast("Logged out of Hearth", "info");
        } catch (err) {
            console.error("Logout error:", err);
        }
        resetAppStateToGuest();
    });
}

// Reset Local State
function resetAppStateToGuest() {
    HearthState.profile = { name: "", email: "", age: "", country: "" };
    HearthState.inventory = [];
    HearthState.history = [];
    HearthState.currentUserDbId = null;
    HearthState.currentRecommendedRecipe = null;

    const resultContainer = document.getElementById("recipe-result-container");
    if (resultContainer) resultContainer.style.display = "none";

    switchTab("home");
    showAuthCard();
}

// Listen to Supabase Session State
function listenToAuthChanges() {
    supabaseClient.auth.onAuthStateChange(async (event, session) => {
        if (session) {
            await loadUserData(session.user);
        } else {
            resetAppStateToGuest();
        }
    });
}

// Fetch all database tables for authenticated user
async function loadUserData(authUser) {
    try {
        // 1. Fetch public profile
        let { data: profile, error } = await supabaseClient
            .from("users")
            .select("*")
            .eq("auth_id", authUser.id)
            .single();

        if (error || !profile) {
            console.warn("Profile not found. Creating user profile.");
            const emailParts = authUser.email.split("@");
            const tempName = emailParts[0].charAt(0).toUpperCase() + emailParts[0].slice(1);

            const metadata = authUser.user_metadata || {};
            const profileName = metadata.name || tempName;
            const profileAge = metadata.age ? parseInt(metadata.age) : null;
            const profileCountry = metadata.country || "";

            let insertRes = await supabaseClient
                .from("users")
                .insert([{
                    name: profileName,
                    age: profileAge,
                    country: profileCountry,
                    auth_id: authUser.id,
                    email: authUser.email
                }])
                .select()
                .single();

            let createError = insertRes.error;
            let newProfile = insertRes.data;

            // Fallback: If 'email' column does not exist or PostgREST schema cache is stale, insert without it
            if (createError && (createError.message.includes("email") || createError.code === "PGRST204" || createError.code === "42703")) {
                console.warn("Retrying profile insert without 'email' column due to database schema cache delay:", createError);
                const retryRes = await supabaseClient
                    .from("users")
                    .insert([{
                        name: profileName,
                        age: profileAge,
                        country: profileCountry,
                        auth_id: authUser.id
                    }])
                    .select()
                    .single();
                createError = retryRes.error;
                newProfile = retryRes.data;
            }

            if (createError) throw createError;
            profile = newProfile;
        }

        HearthState.profile = {
            name: profile.name,
            email: authUser.email,
            age: profile.age,
            country: profile.country
        };
        HearthState.currentUserDbId = profile.user_id;

        // 2. Load inventory
        const { data: dbInventory, error: invError } = await supabaseClient
            .from("inventory")
            .select("*")
            .eq("user_id", profile.user_id);

        if (invError) throw invError;
        HearthState.inventory = dbInventory.map(item => item.ingredient);

        // 3. Load history
        const { data: dbHistory, error: histError } = await supabaseClient
            .from("history")
            .select("*")
            .eq("user_id", profile.user_id)
            .order("timestamp", { ascending: false });

        if (histError) throw histError;

        HearthState.history = dbHistory.map(hist => ({
            id: "hist-" + hist.history_id,
            recipeId: hist.recipe_id,
            recipeTitle: hist.recipe_title,
            cuisine: "Cozy Meal",
            prepTime: 30,
            difficulty: "Easy",
            rating: hist.user_rating,
            cookedAt: new Date(hist.timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
        }));

        // Toggle UI updates
        hideAuthOverlay();
        syncProfileFormAndStats();

    } catch (err) {
        console.error("Error loading user data:", err);
        showToast("Error retrieving database details: " + (err.message || err), "danger");
        // Automatically sign out to prevent getting locked out on a blank screen
        try {
            await supabaseClient.auth.signOut();
        } catch (signOutErr) {
            console.error("Failed to sign out on error:", signOutErr);
        }
        resetAppStateToGuest();
    }
}
