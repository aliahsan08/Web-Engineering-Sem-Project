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

    // --- HOME TAB CONTROLS ---

    // Recommender Input Toggle Close on document click
    document.addEventListener("click", (e) => {
        const wrapper = document.querySelector(".recommend-btn-wrapper");
        if (wrapper && !wrapper.contains(e.target)) {
            wrapper.classList.remove("active");
        }
    });

    // Input text clear button toggle
    const searchInput = document.getElementById("ingredients-search");
    const clearSearchBtn = document.getElementById("clear-search-btn");

    searchInput.addEventListener("input", () => {
        if (searchInput.value.trim().length > 0) {
            clearSearchBtn.style.display = "flex";
        } else {
            clearSearchBtn.style.display = "none";
        }
    });

    clearSearchBtn.addEventListener("click", () => {
        searchInput.value = "";
        clearSearchBtn.style.display = "none";
        searchInput.focus();
    });

    // Enter Button click triggers search directly
    const searchEnterBtn = document.getElementById("search-enter-btn");
    searchEnterBtn.addEventListener("click", () => {
        handleRecommendation("search");
    });
    searchInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            handleRecommendation("search");
        }
    });

    // Toggle options menu
    const recommendTrigger = document.getElementById("recommend-trigger");
    recommendTrigger.addEventListener("click", (e) => {
        e.stopPropagation();
        const wrapper = document.querySelector(".recommend-btn-wrapper");
        wrapper.classList.toggle("active");
    });

    // Dropdown Item Selection
    const menuItems = document.querySelectorAll(".recommend-options-menu .menu-item");
    menuItems.forEach(item => {
        item.addEventListener("click", (e) => {
            const action = item.getAttribute("data-action");
            document.querySelector(".recommend-btn-wrapper").classList.remove("active");
            handleRecommendation(action);
        });
    });

    // --- INVENTORY TAB CONTROLS ---
    const addInvBtn = document.getElementById("add-inventory-btn");
    const invInput = document.getElementById("inventory-item-input");
    const clearAllInvBtn = document.getElementById("clear-all-inventory-btn");
    const invCookBtn = document.getElementById("inventory-cook-btn");

    // Add ingredient
    addInvBtn.addEventListener("click", addIngredientFromInput);
    invInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") addIngredientFromInput();
    });

    // Clear all inventory
    clearAllInvBtn.addEventListener("click", clearAllInventory);

    // Quick cook button from inventory
    invCookBtn.addEventListener("click", () => {
        switchTab("home");
        handleRecommendation("inventory");
    });

    // --- PROFILE TAB CONTROLS ---
    const prefForm = document.getElementById("preferences-form");
    prefForm.addEventListener("submit", (e) => {
        e.preventDefault();

        // Save Details
        const nameInput = document.getElementById("profile-name-input").value.trim();
        const emailInput = document.getElementById("profile-email-input").value.trim();
        const ageInput = parseInt(document.getElementById("profile-age-input").value) || 28;
        const countryInput = document.getElementById("profile-country-input").value.trim();

        saveProfileDetails(nameInput, emailInput, ageInput, countryInput);
    });

    // --- HISTORY TAB CONTROLS ---
    const clearAllHistoryBtn = document.getElementById("clear-all-history-btn");
    clearAllHistoryBtn.addEventListener("click", clearAllHistory);

    // History search filter
    const searchHistoryInput = document.getElementById("search-history-input");
    searchHistoryInput.addEventListener("input", () => {
        renderFullHistory(searchHistoryInput.value);
    });

    // --- MODAL CONTROLS ---
    const modal = document.getElementById("recipe-detail-modal");
    const modalCloseTrigger = document.getElementById("modal-close-trigger");

    modalCloseTrigger.addEventListener("click", () => {
        modal.style.display = "none";
    });

    modal.addEventListener("click", (e) => {
        if (e.target === modal) {
            modal.style.display = "none";
        }
    });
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
    if (tabName === "history") {
        renderFullHistory();
    } else if (tabName === "inventory") {
        renderInventoryPills();
    } else if (tabName === "profile") {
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

// Render inventory tags
function renderInventoryPills() {
    const list = document.getElementById("inventory-pills-list");
    const countText = document.getElementById("inventory-count-text");
    const actionCard = document.getElementById("inventory-action-card");
    const emptyState = document.getElementById("inventory-empty-state");

    if (!list || !emptyState) return;

    // Update count text
    const count = HearthState.inventory.length;
    countText.textContent = `${count} ingredient${count !== 1 ? 's' : ''} in pantry`;

    // Show/hide action cards and empty states
    if (count > 0) {
        actionCard.style.display = "flex";
        emptyState.style.display = "none";
        list.style.display = "flex";
    } else {
        actionCard.style.display = "none";
        emptyState.style.display = "block";
        list.style.display = "none";
    }

    // Clear and build pills list
    list.innerHTML = "";
    if (count > 0) {
        HearthState.inventory.forEach(item => {
            const pill = document.createElement("div");
            pill.className = "ingredient-pill";
            pill.innerHTML = `
                <span>${item}</span>
                <button class="delete-pill-btn" data-ingredient="${item}" title="Remove">
                    <i data-lucide="x"></i>
                </button>
            `;

            // Wire up delete event
            pill.querySelector(".delete-pill-btn").addEventListener("click", () => {
                removeIngredient(item);
            });

            list.appendChild(pill);
        });
    }

    lucide.createIcons();
}

// Add inventory helper from input field
function addIngredientFromInput() {
    const input = document.getElementById("inventory-item-input");
    const rawVal = input.value.trim();
    if (!rawVal) return;
    addIngredient(rawVal);
    input.value = "";
    input.focus();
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

// --- RECOMMENDATION CORE ENGINE LOGIC ---
async function handleRecommendation(actionType) {
    const inputVal = document.getElementById("ingredients-search").value.trim();
    const loader = document.getElementById("recipe-loader");
    const statusText = document.getElementById("loader-status-text");
    const resultContainer = document.getElementById("recipe-result-container");

    // 1. INPUT VALIDATION CHECK
    if (actionType === "search" && !inputVal) {
        showToast("Please type some ingredients in the search bar first!", "info");
        return;
    }

    if (actionType === "inventory" && HearthState.inventory.length === 0) {
        showToast("Your pantry inventory is empty. Add items first!", "danger");
        switchTab("inventory");
        return;
    }

    // 2. RUN SIMULATED LOADER
    resultContainer.style.display = "none";
    loader.style.display = "flex";

    const loadingStates = [
        "Sifting flour...",
        "Chopping herbs...",
        "Preheating the hearth...",
        "Simmering spices...",
        "Stirring the broth...",
        "Plating with love..."
    ];
    let stateIdx = 0;
    statusText.textContent = loadingStates[0];

    const stateInterval = setInterval(() => {
        stateIdx = (stateIdx + 1) % loadingStates.length;
        statusText.textContent = loadingStates[stateIdx];
    }, 300);

    // 3. FETCH RECOMMENDATION FROM BACKEND (required — no client-side fallback)
    let recommended = null;
    let fetchError = null;
    try {
        const { data: { session } } = await supabaseClient.auth.getSession();
        const token = session ? session.access_token : "";

        // 60-second timeout via AbortController (increased for large LLM responses)
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 60000);

        const response = await fetch("/recommend", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Authorization": token ? `Bearer ${token}` : ""
            },
            body: JSON.stringify({
                action: actionType,
                query: inputVal,
                inventory: HearthState.inventory,
                profile: HearthState.profile,
                history: HearthState.history.map(h => ({ recipe_id: h.recipeId, rating: h.rating }))
            }),
            signal: controller.signal
        });

        clearTimeout(timeoutId);

        if (response.ok) {
            const data = await response.json();
            recommended = data.recipe;
        } else {
            // Parse the backend error detail for a user-friendly message
            try {
                const errData = await response.json();
                fetchError = errData.detail || `Server returned status ${response.status}`;
            } catch {
                fetchError = `Server returned status ${response.status}: ${response.statusText}`;
            }
        }
    } catch (apiErr) {
        if (apiErr.name === "AbortError") {
            fetchError = "Request timed out after 15 seconds. Please ensure the backend server is running.";
        } else {
            fetchError = `Could not reach the recommendation server: ${apiErr.message}`;
        }
        console.error("Backend recommendation fetch failed:", apiErr);
    }

    clearInterval(stateInterval);
    loader.style.display = "none";

    if (recommended) {
        HearthState.currentRecommendedRecipe = recommended;
        renderRecommendationResult(recommended);

        // Start streaming the humanized directions!
        const rawDirections = recommended.instructions && recommended.instructions[0] ? recommended.instructions[0] : "";
        let queryText = "comfort food";
        if (actionType === "search") {
            queryText = inputVal;
        } else if (actionType === "inventory") {
            queryText = "pantry ingredients";
        } else if (actionType === "preference") {
            queryText = "taste preferences";
        }
        streamDirections(recommended, rawDirections, recommended.title, queryText);
    } else {
        showToast(fetchError || "Failed to get a recommendation from the server. Please try again.", "danger");
    }
}

// Asynchronously streams humanized recipe directions from the backend to the UI
async function streamDirections(recipe, rawDirections, recipeTitle, queryText) {
    const directionsContainer = document.querySelector(".recipe-directions-prose-container");
    if (!directionsContainer) return;

    // Show a cozy loading indicator/pulsing state in the directions prose
    directionsContainer.innerHTML = `
        <div class="directions-streaming-loader" style="display: flex; align-items: center; gap: 10px; margin-bottom: 16px;">
            <span class="sparkle-spin" style="display: inline-block; animation: spin 2s infinite linear; color: var(--cozy-orange);"><i data-lucide="sparkles"></i></span>
            <span class="streaming-text" style="font-size: 14px; font-style: italic; color: var(--text-secondary);">Hearth is generating directions for you. Please wait...</span>
        </div>
        <p class="recipe-directions-prose streaming-content" style="opacity: 0.6; transition: opacity 0.35s; white-space: pre-wrap;"></p>
    `;
    lucide.createIcons();

    const textElement = directionsContainer.querySelector(".streaming-content");
    let accumulatedText = "";
    let firstChunkReceived = false;

    try {
        const url = `/api/humanize-stream?raw_directions=${encodeURIComponent(rawDirections)}&recipe_title=${encodeURIComponent(recipeTitle)}&user_query=${encodeURIComponent(queryText)}`;
        const response = await fetch(url, {
            method: "POST"
        });

        if (!response.ok) {
            throw new Error(`HTTP error ${response.status}`);
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder("utf-8");

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            const chunk = decoder.decode(value, { stream: true });
            if (chunk) {
                if (!firstChunkReceived) {
                    firstChunkReceived = true;
                    // Remove the loader card when we get the first token
                    const loaderEl = directionsContainer.querySelector(".directions-streaming-loader");
                    if (loaderEl) loaderEl.remove();
                    textElement.style.opacity = "1";
                }
                accumulatedText += chunk;
                // Render text with linebreaks formatted
                textElement.innerHTML = accumulatedText.replace(/\n/g, "<br>");
            }
        }

        // Final fallback if the output is too short or empty
        if (!accumulatedText || accumulatedText.trim().length < 15) {
            textElement.innerHTML = rawDirections.replace(/\n/g, "<br>");
        } else {
            // Save the successfully streamed humanized text back to the recipe state instructions
            recipe.instructions = [accumulatedText];
        }

    } catch (err) {
        console.warn("Streaming humanize failed, falling back to raw directions:", err);
        directionsContainer.innerHTML = `<p class="recipe-directions-prose">${rawDirections.replace(/\n/g, "<br>")}</p>`;
    }
}


// Render dynamic recommended recipe // Render dynamic recommended recipe layout
function renderRecommendationResult(recipe) {
    const container = document.getElementById("recipe-result-container");
    if (!container) return;

    // Check which items are in pantry
    const formattedIngredientsListHTML = recipe.ingredients.map(ing => {
        const cleanIng = cleanIngredientString(ing);
        const hasIngredient = HearthState.inventory.some(invItem => {
            const cleanInv = cleanIngredientString(invItem);
            return cleanIng.includes(cleanInv) || cleanInv.includes(cleanIng);
        });

        const checkedAttr = hasIngredient ? "checked" : "";
        const labelClass = hasIngredient ? 'class="matching-indicator"' : "";
        const badge = hasIngredient ? '<span class="matching-badge">in pantry</span>' : "";

        return `
            <label class="ingredient-check-item">
                <input type="checkbox" ${checkedAttr}>
                <span class="custom-box"></span>
                <span ${labelClass}>${ing}${badge}</span>
            </label>
        `;
    }).join("");

    const directionsProse = `<p class="recipe-directions-prose">${recipe.instructions.map(inst => inst.replace(/\n/g, "<br>")).join("<br><br>")}</p>`;

    // Look up how many times this has been cooked in history and what the last rating was
    const historyEntries = HearthState.history.filter(h => h.recipeId === recipe.id);
    const timesCooked = historyEntries.length;
    const lastRating = timesCooked > 0 ? historyEntries[0].rating : 0;

    const historyText = timesCooked > 0
        ? `<i data-lucide="cookie"></i> You've cooked this ${timesCooked} time${timesCooked !== 1 ? 's' : ''}`
        : `<i data-lucide="info"></i> First time cooking this recipe!`;

    // Render 5 stars, highlighting based on last rating
    const starsHTML = [1, 2, 3, 4, 5].map(val => {
        const selectedClass = val <= lastRating ? "selected" : "";
        return `<i data-lucide="star" class="star-icon ${selectedClass}" data-val="${val}" title="Rate ${val} Star${val !== 1 ? 's' : ''}"></i>`;
    }).join("");

    container.innerHTML = `
        <div class="recipe-display-card">
            <button class="card-close-btn" id="close-result-card-btn" title="Close Card">
                <i data-lucide="x"></i>
            </button>
            
            <div class="recipe-header">
                <div class="recipe-title-meta">
                    <span class="recipe-cuisine-tag">${recipe.cuisine}</span>
                    <h2 style="margin-top: 8px;">${recipe.title}</h2>
                </div>
            </div>

            <div class="recipe-layout-columns">
                <div class="recipe-left">
                    <h3><i data-lucide="book-open"></i> Directions</h3>
                    <div class="recipe-directions-prose-container">
                        ${directionsProse}
                    </div>
                </div>
                <div class="recipe-right">
                    <h3><i data-lucide="shopping-bag"></i> Ingredients</h3>
                    <div class="recipe-ingredients-list">
                        ${formattedIngredientsListHTML}
                    </div>
                </div>
            </div>

            <div class="recipe-actions">
                <span class="recipe-cook-count-hint">
                    ${historyText}
                </span>
                <div class="star-rating-container">
                    <span class="star-rating-label" style="opacity: 0.85; font-size: 12px; margin-right: 8px;">(Rate this recipe to save it to your history)</span>
                    ${starsHTML}
                </div>
            </div>
        </div>
    `;

    container.style.display = "block";
    lucide.createIcons();

    // Hook up Close button
    document.getElementById("close-result-card-btn").addEventListener("click", () => {
        container.style.display = "none";
    });

    // Hook up Star ratings via event delegation on the container.
    // This survives DOM node replacement by lucide.createIcons() after tab switches.
    const starContainer = container.querySelector(".star-rating-container");
    if (starContainer) {
        starContainer.addEventListener("mouseover", (e) => {
            const starEl = e.target.closest("[data-val]");
            if (!starEl) return;
            const val = parseInt(starEl.getAttribute("data-val"));
            const allStars = starContainer.querySelectorAll("[data-val]");
            allStars.forEach(s => {
                const sVal = parseInt(s.getAttribute("data-val"));
                // Remove 'selected' during hover so lower ratings preview correctly
                s.classList.remove("selected");
                if (sVal <= val) {
                    s.classList.add("hovered");
                } else {
                    s.classList.remove("hovered");
                }
            });
        });

        starContainer.addEventListener("mouseout", () => {
            const allStars = starContainer.querySelectorAll("[data-val]");
            allStars.forEach(s => {
                s.classList.remove("hovered");
                // Restore 'selected' based on the stored lastRating
                const sVal = parseInt(s.getAttribute("data-val"));
                const historyEntries = HearthState.history.filter(h => h.recipeId === recipe.id);
                const currentRating = historyEntries.length > 0 ? historyEntries[0].rating : 0;
                if (sVal <= currentRating) {
                    s.classList.add("selected");
                } else {
                    s.classList.remove("selected");
                }
            });
        });

        starContainer.addEventListener("click", (e) => {
            const starEl = e.target.closest("[data-val]");
            if (!starEl) return;
            const val = parseInt(starEl.getAttribute("data-val"));
            markRecipeAsCooked(recipe, val);
        });
    }

    // Scroll smoothly to results
    container.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// Mark cooked, run particles explosion, save to database
async function markRecipeAsCooked(recipe, rating) {
    try {
        const { data, error } = await supabaseClient
            .from("history")
            .insert([{
                user_id: HearthState.currentUserDbId,
                recipe_id: recipe.id,
                recipe_title: recipe.title,
                user_rating: rating
            }])
            .select();

        if (error) throw error;

        const inserted = data[0];
        const historyItem = {
            id: "hist-" + inserted.history_id,
            recipeId: recipe.id,
            recipeTitle: recipe.title,
            cuisine: recipe.cuisine,
            prepTime: recipe.prepTime,
            difficulty: recipe.difficulty,
            rating: rating,
            cookedAt: new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
        };

        HearthState.history.unshift(historyItem);
        renderRecentHistory();
        renderFullHistory();
        syncProfileFormAndStats();

        triggerCozyFlameConfetti();
        renderRecommendationResult(recipe); // Re-renders to update times cooked
        showToast(`Warmed up the kitchen! Rated ${rating} stars and saved to History.`, "success");
    } catch (err) {
        console.error("Error saving history item:", err);
        showToast("Failed to save rating to history", "danger");
    }
}

// Cozy sparks/embers explosion effect on mark cooked
function triggerCozyFlameConfetti() {
    const parent = document.body;
    const colors = ["#F97316", "#F59E0B", "#DC2626", "#F5EBE6"];

    for (let i = 0; i < 35; i++) {
        const span = document.createElement("span");
        span.style.position = "fixed";
        span.style.zIndex = "4000";
        span.style.width = Math.random() * 8 + 4 + "px";
        span.style.height = span.style.width;
        span.style.backgroundColor = colors[Math.floor(Math.random() * colors.length)];
        span.style.borderRadius = "50%";
        span.style.pointerEvents = "none";

        // Spawn around center screen or cursor
        const left = window.innerWidth / 2 + (Math.random() - 0.5) * 100;
        const top = window.innerHeight / 2 + (Math.random() - 0.5) * 100;

        span.style.left = left + "px";
        span.style.top = top + "px";

        // Velocity direction vectors
        const dx = (Math.random() - 0.5) * 400;
        const dy = (Math.random() - 0.8) * 400; // float upwards mostly

        parent.appendChild(span);

        // Animate
        const animation = span.animate([
            { transform: 'translate(0, 0) scale(1)', opacity: 1 },
            { transform: `translate(${dx}px, ${dy}px) scale(0.2)`, opacity: 0 }
        ], {
            duration: 1000 + Math.random() * 500,
            easing: 'cubic-bezier(0.1, 0.8, 0.25, 1)'
        });

        animation.onfinish = () => span.remove();
    }
}

// Render cooked recently on Home tab (Max 3 items)
function renderRecentHistory() {
    const container = document.getElementById("recent-history-container");
    if (!container) return;

    if (HearthState.history.length === 0) {
        container.innerHTML = `
            <div class="empty-history-card">
                <i data-lucide="cookie" class="empty-icon"></i>
                <p class="empty-title">No history yet</p>
                <p class="empty-sub">Your cooked recipes will appear here. Let's simmer your first dish!</p>
            </div>
        `;
    } else {
        container.innerHTML = "";

        // Render up to 3 elements
        const recent = HearthState.history.slice(0, 3);
        recent.forEach(hist => {
            const card = document.createElement("div");
            card.className = "recipe-compact-card";
            const starsStr = "★".repeat(hist.rating || 5) + "☆".repeat(5 - (hist.rating || 5));
            card.innerHTML = `
                <div class="compact-card-top">
                    <div class="compact-card-meta">
                        <span class="recipe-cuisine-tag">${hist.cuisine}</span>
                        <span class="compact-card-cooked-date">${hist.cookedAt}</span>
                    </div>
                    <h3 class="compact-card-title">${hist.recipeTitle}</h3>
                </div>
                <div class="compact-card-footer">
                    <span class="compact-card-rating" style="color: var(--cozy-amber);">${starsStr}</span>
                    <span>Cooked</span>
                </div>
            `;

            // Wire click to view detailed recipe
            card.addEventListener("click", () => {
                openRecipeDetailsInModal(hist.recipeId);
            });

            container.appendChild(card);
        });
    }

    lucide.createIcons();
}

// Render full history grid in History tab
function renderFullHistory(filterText = "") {
    const grid = document.getElementById("full-history-grid");
    const emptyState = document.getElementById("history-empty-state");
    const clearBtn = document.getElementById("clear-all-history-btn");

    if (!grid || !emptyState) return;

    // Filter list
    const filtered = HearthState.history.filter(item => {
        return item.recipeTitle.toLowerCase().includes(filterText.toLowerCase());
    });

    if (HearthState.history.length === 0) {
        grid.innerHTML = "";
        grid.style.display = "none";
        emptyState.style.display = "block";
        clearBtn.style.display = "none";
    } else if (filtered.length === 0) {
        grid.innerHTML = `
            <div class="empty-history-state" style="max-width: 100%;">
                <i data-lucide="search-slash" class="large-empty-icon"></i>
                <h2>No matches found</h2>
                <p>We couldn't find any recipes in your history matching "${filterText}".</p>
            </div>
        `;
        grid.style.display = "block";
        emptyState.style.display = "none";
        clearBtn.style.display = "inline-flex";
    } else {
        grid.innerHTML = "";
        grid.style.display = "grid";
        emptyState.style.display = "none";
        clearBtn.style.display = "inline-flex";

        filtered.forEach(hist => {
            const card = document.createElement("div");
            card.className = "recipe-compact-card";
            const starsStr = "★".repeat(hist.rating || 5) + "☆".repeat(5 - (hist.rating || 5));
            card.innerHTML = `
                <div class="compact-card-top">
                    <div class="compact-card-meta">
                        <span class="recipe-cuisine-tag">${hist.cuisine}</span>
                        <span class="compact-card-cooked-date">${hist.cookedAt}</span>
                    </div>
                    <h3 class="compact-card-title">${hist.recipeTitle}</h3>
                </div>
                <div class="compact-card-footer">
                    <span class="compact-card-rating" style="color: var(--cozy-amber);">${starsStr}</span>
                    <span>Cooked</span>
                </div>
            `;

            // click event to view details
            card.addEventListener("click", () => {
                openRecipeDetailsInModal(hist.recipeId);
            });

            grid.appendChild(card);
        });
    }

    lucide.createIcons();
}

// Open Recipe Detail Dialog Modal
async function openRecipeDetailsInModal(recipeId) {
    const modal = document.getElementById("recipe-detail-modal");
    const modalBody = document.getElementById("modal-recipe-body");
    if (!modalBody) return;

    let recipe = null;

    // Show loading state in modal while retrieving from backend
    modalBody.innerHTML = `
        <div class="modal-header-image" style="display: flex; justify-content: center; align-items: center; min-height: 100px;">
            <i data-lucide="loader" class="animate-spin" style="width:48px; height:48px; color:var(--cozy-orange);"></i>
        </div>
        <div style="text-align:center; margin-top:16px;">
            <p style="font-family: var(--font-fancy); color: var(--text-secondary);">Retrieving recipe details from the hearth...</p>
        </div>
    `;
    modal.style.display = "flex";
    lucide.createIcons();

    try {
        const { data: { session } } = await supabaseClient.auth.getSession();
        const token = session ? session.access_token : "";

        const response = await fetch(`/recipe/${recipeId}`, {
            headers: {
                "Authorization": token ? `Bearer ${token}` : ""
            }
        });

        if (response.ok) {
            const data = await response.json();
            recipe = data.recipe;
        } else {
            console.error("Failed to fetch recipe metadata:", response.statusText);
        }
    } catch (err) {
        console.error("Error fetching recipe from server:", err);
    }

    if (!recipe) {
        showToast("Could not retrieve recipe details from database.", "danger");
        modal.style.display = "none";
        return;
    }

    const formattedIngredientsListHTML = recipe.ingredients.map(ing => `
        <li style="font-size:14px; margin-bottom:8px; list-style-type:square; color:var(--cozy-orange);">
            <span style="color:var(--text-primary);">${ing}</span>
        </li>
    `).join("");

    const directionsProse = `<p class="recipe-directions-prose">${recipe.instructions.map(inst => inst.replace(/\n/g, "<br>")).join("<br><br>")}</p>`;

    modalBody.innerHTML = `
        <div class="modal-header-image">
            <img src="/assets/fireplace.png" style="width:64px; height:64px; object-fit:contain;" class="animate-glow" alt="Hearth Fireplace">
        </div>
        
        <div class="recipe-title-meta" style="margin-bottom: 24px;">
            <span class="recipe-cuisine-tag">${recipe.cuisine}</span>
            <h1 style="font-size: 32px; margin-top:8px; margin-bottom: 12px;">${recipe.title}</h1>
        </div>

        <div class="recipe-layout-columns" style="border-top: 1px solid var(--cozy-card-border); padding-top:24px;">
            <div class="recipe-left">
                <h3><i data-lucide="book-open"></i> Directions</h3>
                <div class="recipe-directions-prose-container">
                    ${directionsProse}
                </div>
            </div>
            <div class="recipe-right">
                <h3><i data-lucide="shopping-bag"></i> Ingredients</h3>
                <ul style="padding-left: 18px; margin-bottom: 20px;">
                    ${formattedIngredientsListHTML}
                </ul>
            </div>
        </div>
    `;

    modal.style.display = "flex";
    lucide.createIcons();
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
        renderInventoryPills();
        renderRecentHistory();
        renderFullHistory();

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

// Add Ingredient
async function addIngredient(name) {
    const cleanVal = name.toLowerCase().trim();
    if (HearthState.inventory.includes(cleanVal)) {
        showToast(`"${name}" is already in your pantry!`, "info");
        return;
    }
    try {
        const { error } = await supabaseClient
            .from("inventory")
            .insert([{ user_id: HearthState.currentUserDbId, ingredient: cleanVal }]);

        if (error) throw error;

        HearthState.inventory.push(cleanVal);
        renderInventoryPills();
        syncProfileFormAndStats();
        showToast(`Added "${name}" to pantry`, "success");
    } catch (err) {
        console.error("Error adding ingredient:", err);
        showToast("Failed to add ingredient", "danger");
    }
}

// Delete Ingredient
async function removeIngredient(name) {
    try {
        const { error } = await supabaseClient
            .from("inventory")
            .delete()
            .eq("user_id", HearthState.currentUserDbId)
            .eq("ingredient", name);

        if (error) throw error;

        HearthState.inventory = HearthState.inventory.filter(i => i !== name);
        renderInventoryPills();
        syncProfileFormAndStats();
        showToast(`Removed "${name}"`, "info");
    } catch (err) {
        console.error("Error removing ingredient:", err);
        showToast("Failed to remove ingredient", "danger");
    }
}

// Clear all inventory
async function clearAllInventory() {
    if (HearthState.inventory.length === 0) return;
    showCozyConfirm("Clear Pantry", "Are you sure you want to clear your pantry?", async () => {
        try {
            const { error } = await supabaseClient
                .from("inventory")
                .delete()
                .eq("user_id", HearthState.currentUserDbId);

            if (error) throw error;

            HearthState.inventory = [];
            renderInventoryPills();
            syncProfileFormAndStats();
            showToast("Pantry inventory cleared", "info");
        } catch (err) {
            console.error("Error clearing inventory:", err);
            showToast("Failed to clear pantry", "danger");
        }
    });
}

// Clear all history
async function clearAllHistory() {
    if (HearthState.history.length === 0) return;
    showCozyConfirm("Clear History", "Are you sure you want to clear your entire recipe history? This cannot be undone.", async () => {
        try {
            const { error } = await supabaseClient
                .from("history")
                .delete()
                .eq("user_id", HearthState.currentUserDbId);

            if (error) throw error;

            HearthState.history = [];
            renderRecentHistory();
            renderFullHistory();
            syncProfileFormAndStats();
            showToast("All cooking history cleared.", "info");
        } catch (err) {
            console.error("Error clearing history:", err);
            showToast("Failed to clear history", "danger");
        }
    });
}

// Update Profile details
async function saveProfileDetails(nameInput, emailInput, ageInput, countryInput) {
    try {
        const { error } = await supabaseClient
            .from("users")
            .update({
                name: nameInput,
                age: ageInput,
                country: countryInput
            })
            .eq("user_id", HearthState.currentUserDbId);

        if (error) throw error;

        HearthState.profile.name = nameInput;
        HearthState.profile.age = ageInput;
        HearthState.profile.country = countryInput;

        syncProfileFormAndStats();
        showToast("Profile details saved successfully!", "success");
    } catch (err) {
        console.error("Error saving profile details:", err);
        showToast("Failed to save profile details", "danger");
    }
}
