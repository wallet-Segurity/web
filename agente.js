import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
    getFirestore,
    collection,
    doc,
    onSnapshot,
    updateDoc,
    arrayUnion,
    getDocs,
    query,
    where
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const firebaseConfig = {
    apiKey: "AIzaSyAAQ4f1wD8W3WOoZANRO5KvOJW2gfP_wwE",
    authDomain: "bancomovil-421ff.firebaseapp.com",
    projectId: "bancomovil-421ff",
    storageBucket: "bancomovil-421ff.firebasestorage.app",
    messagingSenderId: "280973267975",
    appId: "1:280973267975:web:c99d0bc0cd665faee346a2",
    measurementId: "G-LJH4R34Y63"
};

// Credenciales fijas solicitadas
const DEFAULT_AGENT_USER = "AGENTE2026";
const DEFAULT_AGENT_PASS = "AYUDA2026";
const SESSION_KEY = "novawallet_agent_session";

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

let allWallets = [];
let selectedWalletId = null;
let currentFilter = "all";
let searchQuery = "";
let unsubscribeWallets = null;

function showToast(msg) {
    const toast = document.getElementById("toast");
    if (!toast) return;
    toast.textContent = msg;
    toast.classList.add("show");
    setTimeout(() => toast.classList.remove("show"), 3000);
}

function formatMoney(amount) {
    return "$" + Number(amount || 0).toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });
}

function getFormattedDate() {
    return new Date().toLocaleDateString("es-ES", {
        day: "2-digit",
        month: "short",
        hour: "2-digit",
        minute: "2-digit"
    });
}

// AUTENTICACIÓN DEL AGENTE
async function validateAgentCredentials(usernameInput, passwordInput) {
    const userUpper = String(usernameInput || "").trim().toUpperCase();
    const passClean = String(passwordInput || "").trim();

    if (userUpper === DEFAULT_AGENT_USER && passClean === DEFAULT_AGENT_PASS) {
        return { username: DEFAULT_AGENT_USER };
    }

    // También permite validar contra colección opcional 'agentes' en Firestore
    try {
        const q = query(
            collection(db, "agentes"),
            where("username", "==", userUpper),
            where("password", "==", passClean)
        );
        const snap = await getDocs(q);
        if (!snap.empty) {
            return { username: userUpper };
        }
    } catch (err) {
        console.warn("Consulta opcional en agentes omitida:", err.message);
    }

    return null;
}

function enterAgentPanel(agentUsername) {
    sessionStorage.setItem(SESSION_KEY, agentUsername);
    document.getElementById("agentLoginScreen").style.display = "none";
    document.getElementById("agentDashboard").style.display = "flex";
    document.getElementById("agentOperatorLabel").textContent = `Agente: ${agentUsername} • En línea`;
    listenAllSupportChats();
}

function exitAgentPanel() {
    sessionStorage.removeItem(SESSION_KEY);
    if (unsubscribeWallets) {
        unsubscribeWallets();
        unsubscribeWallets = null;
    }
    selectedWalletId = null;
    document.getElementById("agentDashboard").style.display = "none";
    document.getElementById("agentLoginScreen").style.display = "flex";
}

document.getElementById("agentLoginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const userVal = document.getElementById("agentUsername").value;
    const passVal = document.getElementById("agentPassword").value;

    const validAgent = await validateAgentCredentials(userVal, passVal);
    if (!validAgent) {
        return showToast("Usuario o clave de agente incorrectos");
    }

    showToast(`Bienvenido ${validAgent.username}`);
    enterAgentPanel(validAgent.username);
});

document.getElementById("agentLogoutBtn").addEventListener("click", () => {
    exitAgentPanel();
});

// ESCUCHA EN TIEMPO REAL DE LAS CONVERSACIONES EN FIRESTORE
function listenAllSupportChats() {
    if (unsubscribeWallets) {
        unsubscribeWallets();
        unsubscribeWallets = null;
    }

    unsubscribeWallets = onSnapshot(
        collection(db, "wallets"),
        (snapshot) => {
            allWallets = snapshot.docs.map((docSnap) => ({
                id: docSnap.id,
                ...docSnap.data()
            }));
            renderChatsSidebar();
            if (selectedWalletId) {
                renderActiveConversation();
            }
        },
        (error) => {
            console.error("Error escuchando chats en Firestore:", error);
            showToast("Error de permisos al leer chats de soporte en Firestore");
        }
    );
}

function isWalletPendingReply(wallet) {
    if (wallet.supportResolved) return false;
    const msgs = Array.isArray(wallet.supportMessages) ? wallet.supportMessages : [];
    if (msgs.length === 0) return false;
    const lastClientMsg = [...msgs].reverse().find((m) => m.sender === "user");
    const lastAgentMsg = [...msgs].reverse().find((m) => m.sender === "agent");
    if (!lastClientMsg) return false;
    if (!lastAgentMsg) return true;
    return Number(lastClientMsg.id || 0) > Number(lastAgentMsg.id || 0);
}

function getLastMessageTimestamp(wallet) {
    const msgs = Array.isArray(wallet.supportMessages) ? wallet.supportMessages : [];
    if (msgs.length === 0) return 0;
    return Number(msgs[msgs.length - 1].id || 0);
}

function renderChatsSidebar() {
    const container = document.getElementById("userChatsList");
    const badge = document.getElementById("pendingChatsBadge");

    const walletsWithChat = allWallets
        .filter((w) => Array.isArray(w.supportMessages) && w.supportMessages.length > 0)
        .sort((a, b) => getLastMessageTimestamp(b) - getLastMessageTimestamp(a));

    const pendingCount = walletsWithChat.filter(isWalletPendingReply).length;
    if (badge) {
        badge.textContent = `${walletsWithChat.length} chats (${pendingCount} pendientes)`;
    }

    const filtered = walletsWithChat.filter((w) => {
        if (currentFilter === "pending" && !isWalletPendingReply(w)) return false;
        if (searchQuery) {
            const term = searchQuery.toLowerCase();
            const uname = String(w.username || "").toLowerCase();
            const acc = String(w.accountNumber || "").toLowerCase();
            if (!uname.includes(term) && !acc.includes(term)) return false;
        }
        return true;
    });

    if (filtered.length === 0) {
        container.innerHTML = `<div class="empty-state">No hay conversaciones de soporte en esta vista.</div>`;
        return;
    }

    container.innerHTML = filtered
        .map((w) => {
            const msgs = w.supportMessages || [];
            const lastMsg = msgs[msgs.length - 1];
            const pending = isWalletPendingReply(w);
            const isSelected = w.id === selectedWalletId;

            return `
                <div class="chat-list-item ${isSelected ? "active" : ""}" data-wallet-id="${w.id}">
                    <div class="chat-item-top">
                        <span class="chat-item-user">@${w.username || "usuario"}</span>
                        <span class="status-dot ${pending ? "pending" : "answered"}">
                            ${pending ? "Pendiente" : "Atendido"}
                        </span>
                    </div>
                    <div class="chat-item-preview">${lastMsg ? lastMsg.text : "Sin mensajes"}</div>
                </div>
            `;
        })
        .join("");

    container.querySelectorAll(".chat-list-item").forEach((item) => {
        item.addEventListener("click", () => {
            selectedWalletId = item.dataset.walletId;
            renderChatsSidebar();
            renderActiveConversation();
            if (window.innerWidth <= 768) {
                document.querySelector(".chat-sidebar")?.classList.add("hidden-mobile");
                document.querySelector(".chat-conversation-panel")?.classList.remove("hidden-mobile");
            }
        });
    });
}

function renderActiveConversation() {
    const emptyBox = document.getElementById("noChatSelected");
    const activeBox = document.getElementById("activeChatContainer");
    const wallet = allWallets.find((w) => w.id === selectedWalletId);

    if (!wallet) {
        emptyBox.style.display = "flex";
        activeBox.style.display = "none";
        return;
    }

    emptyBox.style.display = "none";
    activeBox.style.display = "flex";

    document.getElementById("activeChatUsername").textContent = `@${wallet.username || "usuario"}`;
    document.getElementById("activeChatMeta").textContent =
        `ID: ${wallet.accountNumber || "----"} • Tel: ${wallet.phone || "N/A"} • Saldo: ${formatMoney(wallet.balance)}`;

    const msgs = Array.isArray(wallet.supportMessages) ? wallet.supportMessages : [];
    const messagesContainer = document.getElementById("agentChatMessages");

    if (msgs.length === 0) {
        messagesContainer.innerHTML = `<div class="empty-state">Este usuario aún no tiene mensajes.</div>`;
        return;
    }

    messagesContainer.innerHTML = msgs
        .map((m) => {
            const isClient = m.sender === "user";
            const authorLabel = isClient
                ? `@${wallet.username || "cliente"}`
                : m.sender === "agent"
                    ? `Agente (${m.agentName || "AGENTE2026"})`
                    : "Bot Automático";

            return `
                <div class="msg-bubble ${isClient ? "client" : "agent"}">
                    <div>${m.text}</div>
                    <span class="msg-meta">${authorLabel} • ${m.date || ""}</span>
                </div>
            `;
        })
        .join("");

    messagesContainer.scrollTop = messagesContainer.scrollHeight;
}

// ENVIAR RESPUESTA DEL AGENTE AL CHAT DEL CLIENTE
async function sendAgentMessage(text) {
    if (!selectedWalletId) return;
    const cleanText = String(text || "").trim();
    if (!cleanText) return;

    const agentName = sessionStorage.getItem(SESSION_KEY) || DEFAULT_AGENT_USER;
    const replyObj = {
        id: Date.now(),
        sender: "agent",
        agentName,
        text: cleanText,
        date: getFormattedDate()
    };

    try {
        await updateDoc(doc(db, "wallets", selectedWalletId), {
            supportMessages: arrayUnion(replyObj),
            supportResolved: false
        });
    } catch (err) {
        console.error("Error enviando respuesta de agente:", err);
        showToast("No se pudo enviar la respuesta");
    }
}

document.getElementById("agentReplyForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = document.getElementById("agentReplyInput");
    const msg = input.value.trim();
    if (!msg) return;
    input.value = "";
    await sendAgentMessage(msg);
});

document.querySelectorAll(".quick-reply-chip").forEach((chip) => {
    chip.addEventListener("click", async () => {
        if (!selectedWalletId) {
            return showToast("Selecciona primero un cliente");
        }
        await sendAgentMessage(chip.dataset.reply || chip.textContent.trim());
    });
});

document.getElementById("btnCloseTicket").addEventListener("click", async () => {
    if (!selectedWalletId) return;
    try {
        await updateDoc(doc(db, "wallets", selectedWalletId), {
            supportResolved: true
        });
        showToast("Chat marcado como atendido");
    } catch (err) {
        showToast("Error al actualizar estado del chat");
    }
});

document.getElementById("searchChatInput").addEventListener("input", (e) => {
    searchQuery = e.target.value.trim();
    renderChatsSidebar();
});

document.querySelectorAll(".filter-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
        document.querySelectorAll(".filter-chip").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        currentFilter = btn.dataset.filter || "all";
        renderChatsSidebar();
    });
});

document.getElementById("backToChatsMobile").addEventListener("click", () => {
    document.querySelector(".chat-sidebar")?.classList.remove("hidden-mobile");
    document.querySelector(".chat-conversation-panel")?.classList.add("hidden-mobile");
});

// Restaurar sesión si ya inició sesión en esta pestaña
const savedSession = sessionStorage.getItem(SESSION_KEY);
if (savedSession) {
    enterAgentPanel(savedSession);
}